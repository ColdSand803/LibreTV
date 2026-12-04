import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { checkLiveUrlAllowed } from '@/lib/ssrf';
import { fetchUpstream, readBytesWithByteLimit, withSingleflight } from '@/lib/fetch-utils';
import { getLiveCache, setLiveCache } from '@/lib/live-cache';
import { currentAndNext, parseXmltvAsync } from '@/lib/xmltv';
import type { EpgProgram } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 30_000;
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** 压缩态/原始态下载上限（32MB），配合 xmltv.ts 解压上限（128MB）双重保护内存 */
const MAX_EPG_DOWNLOAD_BYTES = 32 * 1024 * 1024;

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const sp = new URL(req.url).searchParams;
  const url = sp.get('url')?.trim();
  const channel = sp.get('channel')?.trim();
  if (!url || !channel) return jsonError('缺少 url 或 channel 参数', 400);
  const force = sp.get('force') === '1';

  const verdict = await checkLiveUrlAllowed(url);
  if (!verdict.ok) return jsonError(verdict.reason, 403);

  const key = `live:epg:${url}`;
  let programMap: Map<string, EpgProgram[]> | undefined = force ? undefined : getLiveCache(key);
  if (!programMap) {
    try {
      programMap = await withSingleflight(key, async () => {
        if (!force) {
          const hit = getLiveCache<Map<string, EpgProgram[]>>(key);
          if (hit) return hit;
        }
        const res = await fetchUpstream(url, {
          timeoutMs: FETCH_TIMEOUT_MS,
          retries: 0,
          allowPrivate: true,
          skipFirstHopCheck: true,
        });
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          throw new Error(`${res.status}`);
        }
        const buf = await readBytesWithByteLimit(res, MAX_EPG_DOWNLOAD_BYTES);
        const parsed = await parseXmltvAsync(buf, WINDOW_MS);
        let programCount = 0;
        for (const list of parsed.values()) programCount += list.length;
        const estimatedBytes = Math.max(buf.byteLength * 2, programCount * 256);
        setLiveCache(key, parsed, CACHE_TTL_MS, estimatedBytes);
        return parsed;
      });
    } catch (err) {
      return jsonError(`节目单地址请求失败: ${err instanceof Error ? err.message : '未知错误'}`, 502);
    }
  }

  const programs = programMap.get(channel) ?? [];
  const { current, next } = currentAndNext(programs);

  return NextResponse.json(
    { channelId: channel, current, next, programs },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
