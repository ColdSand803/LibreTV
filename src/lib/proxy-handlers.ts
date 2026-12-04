import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { checkLiveUrlAllowed, isValidProxyUrl } from '@/lib/ssrf';
import { fetchWithSafeRedirects, readTextWithByteLimit } from '@/lib/fetch-utils';
import { rewriteM3u8, LIVE_STREAM_BASE } from '@/lib/m3u8';

const TIMEOUT_MS = parseInt(process.env.REQUEST_TIMEOUT || '8000', 10);
const MAX_RETRIES = parseInt(process.env.MAX_RETRIES || '1', 10);
const HEADER_TIMEOUT_MS = 15_000;
/** m3u8 清单最大读取上限（2MB），防恶意大文件耗尽 Node 内存 */
const MAX_M3U8_BYTES = 2 * 1024 * 1024;
const UA =
  process.env.USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

function isDoubanImageHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'doubanio.com' || h.endsWith('.doubanio.com');
}

/**
 * 未登录即可代理的公开封面图床白名单（严格收敛至纯静态图片 CDN 子域）：
 * 拒绝主站网页域（如 douban.com / bgm.tv），并配合响应跳转后复检与图片 MIME 强校验。
 */
function isAnonymousImageHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    isDoubanImageHost(h) ||
    h === 'doubanio.viki.moe' || h.endsWith('.doubanio.viki.moe') ||
    h === 'lain.bgm.tv'
  );
}

function looksLikeAnonymousImageUrl(target: string): boolean {
  try {
    return isAnonymousImageHost(new URL(target).hostname);
  } catch {
    return false;
  }
}

/** 解码路径段形式的代理目标（网关可能已把 %2F 解码为 /，失败时原样返回） */
export function decodePathTarget(encodedUrl: string): string {
  try { return decodeURIComponent(encodedUrl); } catch { return encodedUrl; }
}

function buildUpstreamReferer(targetUrl: string): string | undefined {
  try {
    const parsed = new URL(targetUrl);
    if (isDoubanImageHost(parsed.hostname) || parsed.hostname.endsWith('.douban.com')) {
      return 'https://movie.douban.com/';
    }
    return `${parsed.origin}/`;
  } catch {
    return undefined;
  }
}

function isDangerousMarkupContentType(contentType: string): boolean {
  const ct = contentType.toLowerCase();
  return (
    ct.includes('text/html') ||
    ct.includes('application/xhtml+xml') ||
    ct.includes('image/svg+xml')
  );
}

function isSafeRasterImageContentType(contentType: string): boolean {
  return /^image\/(jpeg|jpg|png|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)/i.test(contentType.trim());
}

/**
 * 通用流式代理（点播 / 图片）：
 * - fetchWithSafeRedirects 首跳与每一跳均执行 checkUpstreamAllowed（字面量 + DNS 校验），此处无需重复预查 DNS；
 * - 匿名模式强制复检最终跳转域名与位图 Content-Type，阻断开放重定向借道；
 * - 全部响应附加 CSP sandbox 与 X-Content-Type-Options: nosniff，阻断同源 XSS。
 */
export async function handleProxyRequest(req: Request, targetUrl: string): Promise<Response> {
  const guarded = guardRequest(req);
  const isAnonymous = Boolean(guarded);
  if (isAnonymous && !looksLikeAnonymousImageUrl(targetUrl)) return guarded!;

  if (!isValidProxyUrl(targetUrl)) {
    return new NextResponse('无效的 URL', { status: 400 });
  }

  const headers: Record<string, string> = { 'User-Agent': UA, Accept: '*/*' };
  const referer = buildUpstreamReferer(targetUrl);
  if (referer) headers.Referer = referer;

  const range = req.headers.get('range');
  if (range) headers.Range = range;

  let response: Response | undefined;
  let finalUrl = targetUrl;
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const result = await fetchWithSafeRedirects(targetUrl, {
        headers,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      response = result.res;
      finalUrl = result.finalUrl;
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
    }
  }
  if (!response) {
    const msg = lastError instanceof Error ? lastError.message : '未知错误';
    const status = msg.includes('私有/保留网络') || msg.includes('不在允许范围') ? 403 : 502;
    return new NextResponse(`代理请求失败: ${msg}`, { status });
  }

  const contentType = response.headers.get('content-type') || '';

  // 匿名图片通道：302 落地后必须仍在白名单图床，且响应必须是安全位图格式
  if (isAnonymous) {
    if (!looksLikeAnonymousImageUrl(finalUrl) || !isSafeRasterImageContentType(contentType)) {
      await response.body?.cancel().catch(() => {});
      return new NextResponse('未登录仅允许代理白名单静态图片', { status: 403 });
    }
  }

  // 拦截 HTML / SVG 等可执行标记语言，杜绝同源 XSS
  if (isDangerousMarkupContentType(contentType)) {
    await response.body?.cancel().catch(() => {});
    return new NextResponse('不支持代理 HTML/SVG 文档内容', { status: 415 });
  }

  const cleanTargetPath = finalUrl.toLowerCase().split(/[?#]/)[0];
  const isM3u8 =
    !isAnonymous &&
    (contentType.includes('mpegurl') || contentType.includes('x-mpegurl') || cleanTargetPath.endsWith('.m3u8'));

  if (isM3u8) {
    try {
      const text = await readTextWithByteLimit(response, MAX_M3U8_BYTES);
      return new NextResponse(rewriteM3u8(text, finalUrl), {
        status: response.status,
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
      });
    } catch (err) {
      return new NextResponse(
        `播放列表读取失败: ${err instanceof Error ? err.message : '超出大小限制'}`,
        { status: 502 }
      );
    }
  }

  const outHeaders = new Headers();
  for (const name of ['content-type', 'accept-ranges', 'content-range', 'etag', 'last-modified']) {
    const v = response.headers.get(name);
    if (v) outHeaders.set(name, v);
  }
  outHeaders.set('X-Content-Type-Options', 'nosniff');
  outHeaders.set('Content-Security-Policy', "default-src 'none'; sandbox");
  outHeaders.set(
    'Cache-Control',
    isAnonymous && isSafeRasterImageContentType(contentType)
      ? 'public, max-age=2592000'
      : 'private, max-age=3600'
  );

  return new NextResponse(response.body, {
    status: response.status,
    headers: outHeaders,
  });
}

/**
 * 直播流专用长连接代理
 */
export async function handleLiveStreamRequest(req: Request, targetUrl: string): Promise<Response> {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const verdict = await checkLiveUrlAllowed(targetUrl);
  if (!verdict.ok) return jsonError(verdict.reason, 403);

  const controller = new AbortController();
  const onClientAbort = () => controller.abort();
  req.signal.addEventListener('abort', onClientAbort, { once: true });

  const headers: Record<string, string> = { 'User-Agent': UA, Accept: '*/*' };
  const referer = buildUpstreamReferer(targetUrl);
  if (referer) headers.Referer = referer;

  let response: Response;
  let finalUrl: string;
  try {
    const result = await fetchWithSafeRedirects(
      targetUrl,
      { headers, signal: controller.signal },
      { allowPrivate: true, headerTimeoutMs: HEADER_TIMEOUT_MS, skipFirstHopCheck: true }
    );
    response = result.res;
    finalUrl = result.finalUrl;
  } catch (err) {
    req.signal.removeEventListener('abort', onClientAbort);
    return jsonError(
      `直播流连接失败: ${err instanceof Error ? err.message : '未知错误'}`,
      502
    );
  }

  if (!response.ok && response.body) {
    req.signal.removeEventListener('abort', onClientAbort);
    try { await response.body.cancel(); } catch { /* 忽略 */ }
    return NextResponse.json(
      { error: `直播流上游返回 ${response.status}` },
      {
        status: response.status,
        headers: { 'Cache-Control': 'no-store', 'X-Live-Upstream-Status': String(response.status) },
      }
    );
  }

  const contentType = response.headers.get('content-type') || '';
  const isM3u8 =
    contentType.includes('mpegurl') || contentType.includes('x-mpegurl') ||
    finalUrl.toLowerCase().split(/[?#]/)[0].endsWith('.m3u8');

  if (isM3u8) {
    req.signal.removeEventListener('abort', onClientAbort);
    try {
      const text = await readTextWithByteLimit(response, MAX_M3U8_BYTES);
      return new NextResponse(rewriteM3u8(text, finalUrl, 0, LIVE_STREAM_BASE), {
        status: response.status,
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (err) {
      return jsonError(
        `直播清单读取失败: ${err instanceof Error ? err.message : '超出大小限制'}`,
        502
      );
    }
  }

  const outHeaders = new Headers();
  const ct = contentType || 'video/mp2t';
  outHeaders.set('Content-Type', ct);
  outHeaders.set('Cache-Control', 'no-store, no-transform');
  outHeaders.set('X-Content-Type-Options', 'nosniff');
  outHeaders.set('X-Accel-Buffering', 'no');

  return new NextResponse(response.body, {
    status: response.status,
    headers: outHeaders,
  });
}
