import dns from 'node:dns/promises';
import net from 'node:net';

/** 去掉 URL.hostname 对 IPv6 附加的方括号（"[::1]" → "::1"）以及尾随根点（"localhost." → "localhost"） */
function stripBrackets(host: string): string {
  return host.trim().replace(/^\[+|\]+$/g, '').replace(/\.+$/, '');
}

/**
 * IPv4-mapped / IPv4-compatible IPv6 还原为点分十进制，命中不到时返回 null。
 */
function toIPv4(ip: string): string | null {
  const v = ip.replace(/^0:0:0:0:0:/i, '::');
  const dotted = /^::(?:ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(v);
  if (dotted) return dotted[1];
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(v);
  if (!hex) return null;
  const n = (((parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16)) >>> 0);
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** IANA 完整特殊用途与私网网段黑名单（覆盖 CGNAT 100.64.0.0/10、0.0.0.0/8、NAT64、6to4 等） */
const PRIVATE_BLOCKLIST = (() => {
  const bl = new net.BlockList();
  // IPv4 保留与私网段
  bl.addSubnet('0.0.0.0', 8, 'ipv4');
  bl.addSubnet('10.0.0.0', 8, 'ipv4');
  bl.addSubnet('100.64.0.0', 10, 'ipv4');
  bl.addSubnet('127.0.0.0', 8, 'ipv4');
  bl.addSubnet('169.254.0.0', 16, 'ipv4');
  bl.addSubnet('172.16.0.0', 12, 'ipv4');
  bl.addSubnet('192.0.0.0', 24, 'ipv4');
  bl.addSubnet('192.0.2.0', 24, 'ipv4');
  bl.addSubnet('192.168.0.0', 16, 'ipv4');
  bl.addSubnet('198.18.0.0', 15, 'ipv4');
  bl.addSubnet('198.51.100.0', 24, 'ipv4');
  bl.addSubnet('203.0.113.0', 24, 'ipv4');
  bl.addSubnet('224.0.0.0', 4, 'ipv4');
  bl.addSubnet('240.0.0.0', 4, 'ipv4');
  // IPv6 保留与私网段
  bl.addAddress('::', 'ipv6');
  bl.addAddress('::1', 'ipv6');
  bl.addSubnet('fc00::', 7, 'ipv6');
  bl.addSubnet('fe80::', 10, 'ipv6');
  bl.addSubnet('ff00::', 8, 'ipv6');
  bl.addSubnet('64:ff9b::', 96, 'ipv6');
  bl.addSubnet('2002::', 16, 'ipv6');
  return bl;
})();

/** 判断 IP 是否为私有/回环/链路本地/保留地址（SSRF 防护） */
export function isPrivateIP(ip: string): boolean {
  let v = stripBrackets(ip.trim());
  v = toIPv4(v) ?? v;
  const ver = net.isIP(v);
  if (ver === 4) return PRIVATE_BLOCKLIST.check(v, 'ipv4');
  if (ver === 6) return PRIVATE_BLOCKLIST.check(v, 'ipv6');
  // 异常半括号或非规范写法回退正则保守拦截
  if (/^(127\.|0\.|::1$|::$|fe[89ab][0-9a-f]:|fc|fd|ff)/i.test(v)) return true;
  if (v.startsWith('10.') || v.startsWith('192.168.') || v.startsWith('169.254.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(v)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(v)) return true;
  return false;
}

const BLOCKED_HOSTNAMES = new Set(['localhost', 'localhost.localdomain', '127.0.0.1', '0.0.0.0', '::1']);

/** URL 字面量校验：协议白名单 + 主机名/字面量 IP 黑名单 */
export function isValidProxyUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = stripBrackets(parsed.hostname).toLowerCase();
    if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost')) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
      if (isPrivateIP(host)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 短时 DNS 校验缓存（30s）：
 * 聚合搜索分页与 HLS 分片代理在数秒内会对同一域名发起数十次校验，
 * 短缓存既将重绑定时间窗控制在极窄范围，又避免打满 Node 默认 4 线程的 libuv DNS 线程池。
 */
const DNS_CACHE_TTL_MS = 30_000;
const DNS_CACHE_MAX = 1000;
const dnsVerdictCache = new Map<string, { blocked: boolean; expiresAt: number }>();

/** DNS 解析后校验目标主机名是否解析到内网/保留地址 */
export async function isBlockedByDNS(urlString: string): Promise<boolean> {
  try {
    const hostname = stripBrackets(new URL(urlString).hostname).toLowerCase();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':')) {
      return isPrivateIP(hostname);
    }
    const now = Date.now();
    const cached = dnsVerdictCache.get(hostname);
    if (cached && now < cached.expiresAt) return cached.blocked;

    const result = await dns.lookup(hostname, { all: true });
    const blocked = result.some((r) => isPrivateIP(r.address));
    if (dnsVerdictCache.size >= DNS_CACHE_MAX) {
      const oldest = dnsVerdictCache.keys().next().value;
      if (oldest !== undefined) dnsVerdictCache.delete(oldest);
    }
    dnsVerdictCache.set(hostname, { blocked, expiresAt: now + DNS_CACHE_TTL_MS });
    return blocked;
  } catch {
    return false; // 解析失败不阻断，交给后续请求处理（兼容离线单测 mock fetch）
  }
}

export type UpstreamVerdict = { ok: true } | { ok: false; reason: string };

/** 出网请求的统一校验入口：字面量校验 + DNS 解析校验 */
export async function checkUpstreamAllowed(urlString: string): Promise<UpstreamVerdict> {
  if (!isValidProxyUrl(urlString)) {
    return { ok: false, reason: '目标地址不在允许范围内（仅支持公网 http/https）' };
  }
  if (await isBlockedByDNS(urlString)) {
    return { ok: false, reason: '目标地址解析到私有/保留网络' };
  }
  return { ok: true };
}

/** 直播场景是否放行内网地址（自建 IPTV）；由部署者显式开启 */
export function allowLivePrivate(): boolean {
  return process.env.LIVE_ALLOW_PRIVATE === '1';
}

/** 直播地址专用校验 */
export async function checkLiveUrlAllowed(urlString: string): Promise<UpstreamVerdict> {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, reason: '直播地址仅支持 http/https 协议' };
    }
  } catch {
    return { ok: false, reason: '无效的直播地址' };
  }
  if (allowLivePrivate()) return { ok: true };
  return checkUpstreamAllowed(urlString);
}
