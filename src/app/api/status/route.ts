import { NextResponse } from 'next/server';
import { isPasswordConfigured, sessionFromCookieHeader } from '@/lib/auth';
import { getEnvSources } from '@/lib/env-sources';
import { getEnvLiveSources } from '@/lib/env-live-sources';
import { getEnvSubscriptions } from '@/lib/env-subscriptions';
import { getEnvRecommendSource } from '@/lib/env-recommend-source';
import { getEnvImageMode } from '@/lib/env-image-mode';

export const runtime = 'nodejs';

/**
 * 站点状态：客户端据此决定是否弹出登录框 / 提示管理员配置密码，并获取预置源。
 * 安全收敛：未完成密码鉴权前，不向匿名访问者下发任何预置采集站、直播源或订阅地址，
 * 防止爬虫/扫描器直接抓取私有 IPTV 令牌或预置源清单；登录成功后由客户端刷新本接口获取。
 */
export async function GET(req: Request) {
  const passwordRequired = isPasswordConfigured();
  const verified = passwordRequired && sessionFromCookieHeader(req.headers.get('cookie'));
  const headers = { 'Cache-Control': 'private, no-store' };

  if (!verified) {
    return NextResponse.json(
      {
        passwordRequired,
        verified: false,
        version: process.env.APP_VERSION || 'dev',
        defaultSources: [],
        defaultLiveSources: [],
        defaultSubscriptions: [],
        defaultRecommendSource: null,
        defaultImageMode: null,
      },
      { headers }
    );
  }

  return NextResponse.json(
    {
      passwordRequired,
      verified: true,
      version: process.env.APP_VERSION || 'dev',
      defaultSources: getEnvSources(),
      defaultLiveSources: getEnvLiveSources(),
      defaultSubscriptions: getEnvSubscriptions(),
      defaultRecommendSource: getEnvRecommendSource() ?? null,
      defaultImageMode: getEnvImageMode() ?? null,
    },
    { headers }
  );
}
