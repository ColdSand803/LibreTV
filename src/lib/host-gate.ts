/**
 * 全局按 host 限并发（模块级闸门，跨请求共享）。
 * 支持 AbortSignal：客户端在排队期间断开连接时立即摘除等待者并释放空闸门，防止死请求饿死队列。
 */

const PER_HOST_CONCURRENCY = 3;

const hostGates = new Map<string, { active: number; waiters: (() => void)[] }>();

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** 取一个该 host 的在途名额，返回释放函数；名额满时排队等待 */
export function acquireHostSlot(host: string, signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('已取消', 'AbortError'));
  }
  let gate = hostGates.get(host);
  if (!gate) {
    gate = { active: 0, waiters: [] };
    hostGates.set(host, gate);
  }
  const g = gate;
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      const idx = g.waiters.indexOf(take);
      if (idx >= 0) g.waiters.splice(idx, 1);
      if (g.active === 0 && g.waiters.length === 0) hostGates.delete(host);
      reject(signal?.reason ?? new DOMException('已取消', 'AbortError'));
    };

    const take = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      g.active++;
      resolve(() => {
        g.active--;
        const next = g.waiters.shift();
        if (next) next();
        else if (g.active === 0) hostGates.delete(host);
      });
    };

    if (g.active < PER_HOST_CONCURRENCY) {
      take();
    } else {
      signal?.addEventListener('abort', onAbort, { once: true });
      g.waiters.push(take);
    }
  });
}

/** 在 host 闸门内执行 fn：排队等待的时间不占用 fn 内部的超时预算 */
export async function withHostLimit<T>(
  url: string,
  fn: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const release = await acquireHostSlot(hostOf(url), signal);
  try {
    return await fn();
  } finally {
    release();
  }
}
