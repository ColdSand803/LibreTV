/* eslint-disable @typescript-eslint/no-explicit-any -- mux.js 无完整类型定义 */

/**
 * MP4 转封装（基于 mux.js，按需动态导入）。
 *
 * HLS 的 TS 分片对浏览器不可直接播放，下载产物要做 TS→fMP4 转封装：
 * mux.js 的 Transmuxer 每次 flush 产出一段 fMP4（首次含 initSegment），
 * 因此可以边下载边流式写入文件，不需要把整集聚合在内存里；
 * 同时将 mux.js 改为首次转封装时动态 import，彻底移出首屏 First Load JS。
 */

/** mux.js 写 mvhd 时用的 movie timescale（90kHz） */
const MOVIE_TIMESCALE = 90_000;
/** ISO BMFF 的「时长未知」哨兵值 */
const UNKNOWN_DURATION = 0xffffffff;

function readU32(buf: Uint8Array, off: number): number {
  return ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
}

function writeU32(buf: Uint8Array, off: number, value: number): void {
  buf[off] = (value >>> 24) & 0xff;
  buf[off + 1] = (value >>> 16) & 0xff;
  buf[off + 2] = (value >>> 8) & 0xff;
  buf[off + 3] = value & 0xff;
}

function boxType(buf: Uint8Array, off: number): string {
  return String.fromCharCode(buf[off], buf[off + 1], buf[off + 2], buf[off + 3]);
}

/** 遍历 [start, end) 内的同级 box；遇到 size===1（64 位 largesize）或越界即放弃，避免误改 */
function walkBoxes(
  buf: Uint8Array,
  start: number,
  end: number,
  visit: (type: string, payload: number, boxEnd: number) => void
): void {
  let off = start;
  while (off + 8 <= end) {
    const size = readU32(buf, off);
    if (size < 8 || off + size > end) return;
    visit(boxType(buf, off + 4), off + 8, off + size);
    off += size;
  }
}

/**
 * 把 mux.js 初始化段里的「未知时长」哨兵值替换成真实时长。
 */
export function patchInitSegmentDuration(init: Uint8Array, seconds: number): Uint8Array {
  if (!Number.isFinite(seconds) || seconds <= 0) return init;
  const ticks = Math.min(Math.round(seconds * MOVIE_TIMESCALE), UNKNOWN_DURATION - 1);
  const out = init.slice();
  walkBoxes(out, 0, out.length, (type, payload, boxEnd) => {
    if (type !== 'moov') return;
    walkBoxes(out, payload, boxEnd, (childType, childPayload, childEnd) => {
      if (childType === 'mvhd') {
        if (out[childPayload] === 0 && childPayload + 20 <= childEnd) {
          writeU32(out, childPayload + 16, ticks);
        }
        return;
      }
      if (childType !== 'trak') return;
      walkBoxes(out, childPayload, childEnd, (leafType, leafPayload, leafEnd) => {
        if (leafType !== 'tkhd') return;
        if (out[leafPayload] === 0 && leafPayload + 24 <= leafEnd) {
          writeU32(out, leafPayload + 20, ticks);
        }
      });
    });
  });
  return out;
}

export interface StreamingTransmuxerOptions {
  /** 整集真实时长（秒）；用于回填 moov 时长，缺省则保留「未知时长」哨兵值 */
  durationSeconds?: number;
}

let cachedMuxModule: any = null;
async function loadMuxJs(): Promise<any> {
  if (cachedMuxModule) return cachedMuxModule;
  // @ts-expect-error - mux.js 没有完整的 TypeScript 类型定义
  const mod = await import('mux.js');
  cachedMuxModule = mod.default ?? mod;
  return cachedMuxModule;
}

export class StreamingTransmuxer {
  private transmuxer: any = null;
  private writer?: { write(data: Uint8Array): Promise<void>; close?(): Promise<void>; abort?(): Promise<void> };
  private initWritten = false;
  private segmentCount = 0;
  private writeChain: Promise<void> = Promise.resolve();
  private writeError: Error | undefined;
  private durationSeconds: number | undefined;

  constructor(
    writer?: { write(data: Uint8Array): Promise<void>; close?(): Promise<void>; abort?(): Promise<void> },
    options?: StreamingTransmuxerOptions
  ) {
    this.writer = writer;
    this.durationSeconds = options?.durationSeconds;
  }

  private async ensureEngine(): Promise<any> {
    if (this.transmuxer) return this.transmuxer;
    const muxjs = await loadMuxJs();
    const engine = new muxjs.mp4.Transmuxer({ keepOriginalTimestamps: true });
    engine.on('data', (segment: any) => {
      const media = new Uint8Array(segment.data);
      const data: Uint8Array = this.initWritten
        ? media
        : concat(
            this.durationSeconds
              ? patchInitSegmentDuration(new Uint8Array(segment.initSegment), this.durationSeconds)
              : new Uint8Array(segment.initSegment),
            media
          );
      this.initWritten = true;
      this.segmentCount += 1;
      this.writeChain = this.writeChain.then(() => this.writer?.write(data));
      this.writeChain.catch((err) => {
        this.writeError = err instanceof Error ? err : new Error(String(err));
      });
    });
    this.transmuxer = engine;
    return engine;
  }

  setWriter(writer: { write(data: Uint8Array): Promise<void>; close?(): Promise<void>; abort?(): Promise<void> }): void {
    this.writer = writer;
  }

  getSegmentCount(): number {
    return this.segmentCount;
  }

  /** push 一个 TS 分片并立刻 flush 出 fMP4 片段 */
  async pushAndTransmux(tsData: Uint8Array): Promise<void> {
    const engine = await this.ensureEngine();
    engine.push(tsData);
    engine.flush();
    await this.writeChain;
    if (this.writeError) {
      const err = this.writeError;
      this.writeError = undefined;
      throw err;
    }
  }

  /** 收尾：最后一次 flush 并关闭写入流 */
  async finish(): Promise<void> {
    if (this.transmuxer) {
      this.transmuxer.flush();
    }
    await this.writeChain;
    if (this.writeError) {
      const err = this.writeError;
      this.writeError = undefined;
      throw err;
    }
    await this.writer?.close?.();
  }

  async abort(): Promise<void> {
    try {
      await this.writer?.abort?.();
    } catch { /* 忽略 */ }
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
