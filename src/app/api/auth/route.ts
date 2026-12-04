import { NextResponse } from 'next/server';
import {
  SESSION_COOKIE,
  checkRateLimit,
  recordAuthFailure,
  sessionFromCookieHeader,
  signSession,
  checkPassword,
  clearRateLimit,
  isPasswordConfigured,
} from '@/lib/auth';

export const runtime = 'nodejs';

function resolveCookieSecure(req: Request): boolean {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return (req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ?? 'http') === 'https';
}

function extractClientIp(req: Request): string {
  // 默认取 x-real-ip 或反向代理追加在最右侧的跳点，防客户端伪造左侧 X-Forwarded-For 绕过限流
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const hops = xff.split(',').map((s) => s.trim()).filter(Boolean);
    if (hops.length > 0) {
      return process.env.TRUST_FIRST_XFF === '1' ? hops[0] : hops[hops.length - 1];
    }
  }
  return req.headers.get('x-real-ip')?.trim() || 'direct';
}

export async function POST(req: Request) {
  if (!isPasswordConfigured()) {
    return NextResponse.json(
      { success: false, error: '服务器未设置 PASSWORD 环境变量，请联系管理员配置' },
      { status: 503 }
    );
  }

  const ip = extractClientIp(req);
  if (!checkRateLimit(ip)) {
    return NextResponse.json(
      { success: false, error: '尝试次数过多，请 10 分钟后再试' },
      { status: 429 }
    );
  }

  let password = '';
  try {
    const body = (await req.json()) as { password?: string };
    password = String(body.password ?? '');
  } catch {
    return NextResponse.json({ success: false, error: '请求格式错误' }, { status: 400 });
  }

  if (!checkPassword(password)) {
    recordAuthFailure();
    return NextResponse.json({ success: false, error: '密码错误' }, { status: 401 });
  }

  clearRateLimit(ip);
  const { token, expiresAt } = signSession();
  const res = NextResponse.json({ success: true });
  const secure = resolveCookieSecure(req);
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: Math.floor((expiresAt - Date.now()) / 1000),
    path: '/',
  });
  return res;
}

/** GET：查询当前会话状态 */
export async function GET(req: Request) {
  const verified = sessionFromCookieHeader(req.headers.get('cookie'));
  return NextResponse.json(
    { success: true, verified },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

/** DELETE：登出 */
export async function DELETE(req: Request) {
  const res = NextResponse.json({ success: true });
  res.cookies.set(SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: resolveCookieSecure(req),
    maxAge: 0,
    path: '/',
  });
  return res;
}
