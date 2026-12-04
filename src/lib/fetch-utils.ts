/** 服务端上游请求工具：超时、重试、安全跳转、流式限长读取、LRU 缓存与 Singleflight 合并 */

import { checkLiveUrlAllowed, checkUpstreamAllowed } from './ssrf';

export interface FetchOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
  /**
   * 安全跳转（默认开启）：禁用 fetch 的自动跟随，改为手动逐跳跟随，
   * 每一跳重新执行 SSRF 校验——否则公网 URL 可 302 跳转到内网地址绕过预检。
   */
  safeRedirects?: boolean;
  /**
   * 直播场景放行内网地址（自建 IPTV）：仅在部署者设置 LIVE_ALLOW_PRIVATE=1 时生效。
   * 校验复用 checkLiveUrlAllowed，与直播流代理使用同一把尺子。
   */
  allowPrivate?: boolean;
  /** 调用方已在入口对首跳 URL 执行过同口径 SSRF 校验时跳过 hop=0 复查 */
  skipFirstHopCheck?: boolean;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECT_HOPS = 5;

export interface FetchResult {
  res: Response;
  /** 跟随重定向后的最终 URL */
  finalUrl: string;
}

export interface SafeRedirectOptions {
  allowPrivate?: boolean;
  headerTimeoutMs?: number;
  skipFirstHopCheck?: boolean;
}

/**
 * 手动逐跳跟随重定向，每一跳重新执行 SSRF 校验，并在丢弃 3xx 响应前主动释放连接体。
 */
export async function fetchWithSafeRedirects(
  url: string,
  init: Omit<RequestInit, 'redirect'> = {},
  options: SafeRedirectOptions = {}
): Promise<FetchResult> {
  const { allowPrivate = false, headerTimeoutMs, skipFirstHopCheck = false } = options;
  let current = url;
  const controller = new AbortController();
  if (init.signal) {
    if (init.signal.aborted) controller.abort(init.signal.reason);
    else init.signal.addEventListener('abort', () => controller.abort(init.signal?.reason), { once: true });
  }
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (!(hop === 0 && skipFirstHopCheck)) {
      const verdict = allowPrivate
        ? await checkLiveUrlAllowed(current)
        : await checkUpstreamAllowed(current);
      if (!verdict.ok) {
        throw new Error(`跳转目标被拒绝: ${verdict.reason}`);
      }
    }
    const timer = headerTimeoutMs ? setTimeout(() => controller.abort(), headerTimeoutMs) : null;
    let res: Response;
    try {
      res = await fetch(current, { ...init, signal: controller.signal, redirect: 'manual' });
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!REDIRECT_STATUSES.has(res.status)) return { res, finalUrl: current };
    const location = res.headers.get('location');
    if (!location) return { res, finalUrl: current };
    // 释放当前 3xx 响应体，使 undici 连接池可立即复用底层连接
    await res.body?.cancel().catch(() => {});
    current = new URL(location, current).href;
  }
  throw new Error('重定向次数过多');
}

export async function fetchUpstream(url: string, options: FetchOptions = {}): Promise<Response> {
  return (await fetchUpstreamWithMeta(url, options)).res;
}

/** 同 fetchUpstream，额外返回重定向后的最终 URL */
export async function fetchUpstreamWithMeta(url: string, options: FetchOptions = {}): Promise<FetchResult> {
  const {
    timeoutMs = 8000,
    retries = 0,
    safeRedirects = true,
    allowPrivate = false,
    skipFirstHopCheck = false,
    ...init
  } = options;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      if (!safeRedirects) {
        const res = await fetch(url, {
          ...init,
          signal,
          redirect: init.redirect ?? 'follow',
        });
        return { res, finalUrl: res.url || url };
      }
      return await fetchWithSafeRedirects(
        url,
        { ...init, signal },
        { allowPrivate, skipFirstHopCheck }
      );
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('上游请求失败');
}

export async function fetchUpstreamJson<T = unknown>(url: string, options: FetchOptions = {}): Promise<T> {
  const res = await fetchUpstream(url, options);
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`上游请求失败: ${res.status}`);
  }
  const data = (await res.json()) as T;
  return data;
}

type ByteReadable = Pick<Response, 'headers' | 'body' | 'arrayBuffer'>;

function formatByteLimit(maxBytes: number): string {
  return maxBytes >= 1024 * 1024
    ? `${Math.round(maxBytes / 1024 / 1024)}MB`
    : `${Math.max(1, Math.round(maxBytes / 1024))}KB`;
}

/**
 * 带硬性字节上限读取响应/请求 Buffer：超出 maxBytes 立即中止流并抛错，防止超大文件打爆 Node 堆内存。
 */
export async function readBytesWithByteLimit(res: ByteReadable, maxBytes: number): Promise<Buffer> {
  const contentLength = parseInt(res.headers.get('content-length') || '0', 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`响应或请求体积超限（>${formatByteLimit(maxBytes)}）`);
  }
  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`响应或请求体积超限（>${formatByteLimit(maxBytes)}）`);
    }
    return Buffer.from(ab);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`响应或请求体积超限（>${formatByteLimit(maxBytes)}）`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/** 带硬性字节上限读取 UTF-8 文本响应/请求 */
export async function readTextWithByteLimit(res: ByteReadable, maxBytes: number): Promise<string> {
  const buf = await readBytesWithByteLimit(res, maxBytes);
  return buf.toString('utf8');
}

/** 内存 LRU+TTL 缓存（淘汰最久未访问项，替代旧版超 500 条整表 clear() 造成的缓存雪崩） */
const MAX_CACHE_ENTRIES = 2000;
const cache = new Map<string, { value: unknown; expiresAt: number }>();

export function getCache<T>(key: string): T | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return undefined;
  }
  // 命中时移至 Map 末尾，实现 O(1) LRU
  cache.delete(key);
  cache.set(key, entry);
  return entry.value as T;
}

export function setCache(key: string, value: unknown, ttlMs: number): void {
  const now = Date.now();
  cache.delete(key);
  if (cache.size >= MAX_CACHE_ENTRIES) {
    for (const [k, v] of cache) {
      if (now > v.expiresAt) cache.delete(k);
    }
    while (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  cache.set(key, { value, expiresAt: now + ttlMs });
}

/** Singleflight 在途请求合并：相同 key 的并发缓存未命中共享同一个上游 Promise，防缓存击穿与豆瓣限流 */
const inflightMap = new Map<string, Promise<unknown>>();

export function withSingleflight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflightMap.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = fn().finally(() => {
    inflightMap.delete(key);
  });
  inflightMap.set(key, promise);
  return promise;
}
