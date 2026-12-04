'use client';

import { useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { useRouter, useSearchParams } from 'next/navigation';
import { api } from '@/lib/client-api';
import { db } from '@/lib/db';
import { useAuth } from '@/components/auth';
import { useAppStore } from '@/lib/store';
import { buildWatchUrl, formatTime } from '@/lib/utils';
import { NetflixHero } from './netflix-hero';
import { NetflixRow, type NetflixRowCardItem } from './netflix-row';
import type { DoubanItem } from '@/lib/types';

interface NetflixHomeProps {
  onPick: (title: string) => void;
}

const RECOMMEND_STALE_MS = 10 * 60_000;

export function NetflixHome({ onPick }: NetflixHomeProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const cat = searchParams.get('cat') || '';
  const { verified } = useAuth();
  const doubanEnabled = useAppStore((s) => s.doubanEnabled);
  const recommendSource = useAppStore((s) => s.recommendSource);

  const canFetch = verified && doubanEnabled;
  const isHomeOverview = !cat;
  const useHotListOverview = isHomeOverview && recommendSource === 'hot-list';
  const useBangumiOverview = isHomeOverview && recommendSource === 'bangumi';
  const useDoubanOverview = isHomeOverview && recommendSource === 'douban';

  // 1. 最近观看历史记录（本地 IndexedDB，无需联网）
  const historyEntries = useLiveQuery(
    () => db.history.orderBy('timestamp').reverse().limit(12).toArray(),
    []
  );

  // —— 热榜模式（默认：免豆瓣防爬封禁，经 60s API） ——
  const hotTeleplayQuery = useQuery({
    queryKey: ['hot-list', 'baidu_teleplay'],
    queryFn: ({ signal }) => api.hotList('baidu_teleplay', signal),
    enabled: canFetch && useHotListOverview,
    staleTime: RECOMMEND_STALE_MS,
  });
  const hotMovieWeeklyQuery = useQuery({
    queryKey: ['hot-list', 'douban_movie_weekly'],
    queryFn: ({ signal }) => api.hotList('douban_movie_weekly', signal),
    enabled: canFetch && useHotListOverview,
    staleTime: RECOMMEND_STALE_MS,
  });
  const hotTvChineseQuery = useQuery({
    queryKey: ['hot-list', 'douban_tv_chinese'],
    queryFn: ({ signal }) => api.hotList('douban_tv_chinese', signal),
    enabled: canFetch && useHotListOverview,
    staleTime: RECOMMEND_STALE_MS,
  });
  const hotTvGlobalQuery = useQuery({
    queryKey: ['hot-list', 'douban_tv_global'],
    queryFn: ({ signal }) => api.hotList('douban_tv_global', signal),
    enabled: canFetch && useHotListOverview,
    staleTime: RECOMMEND_STALE_MS,
  });

  // —— 豆瓣分类请求（仅在对应分类页或明确选择豆瓣推荐源时按需拉取，杜绝 7 路并发打爆） ——
  const needMovie = canFetch && (cat === 'movie' || useDoubanOverview);
  const needTv = canFetch && (cat === 'tv' || useDoubanOverview);
  const needShortDrama = canFetch && (cat === 'shortdrama' || useDoubanOverview);
  const needAnime = canFetch && (cat === 'anime' || isHomeOverview);

  const movieTrendingQuery = useQuery({
    queryKey: ['douban', 'movie', '热门'],
    queryFn: ({ signal }) => api.douban('movie', '热门', 0, 20, signal),
    enabled: needMovie,
    staleTime: RECOMMEND_STALE_MS,
  });

  const topRatedQuery = useQuery({
    queryKey: ['douban', 'movie', '豆瓣高分'],
    queryFn: ({ signal }) => api.douban('movie', '豆瓣高分', 0, 20, signal),
    enabled: needMovie,
    staleTime: RECOMMEND_STALE_MS,
  });

  const scifiQuery = useQuery({
    queryKey: ['douban', 'movie', '科幻'],
    queryFn: ({ signal }) => api.douban('movie', '科幻', 0, 20, signal),
    enabled: canFetch && cat === 'movie',
    staleTime: RECOMMEND_STALE_MS,
  });

  const tvTrendingQuery = useQuery({
    queryKey: ['douban', 'tv', '热门'],
    queryFn: ({ signal }) => api.douban('tv', '热门', 0, 20, signal),
    enabled: needTv,
    staleTime: RECOMMEND_STALE_MS,
  });

  const usTvQuery = useQuery({
    queryKey: ['douban', 'tv', '美剧'],
    queryFn: ({ signal }) => api.douban('tv', '美剧', 0, 20, signal),
    enabled: canFetch && cat === 'tv',
    staleTime: RECOMMEND_STALE_MS,
  });

  const shortDramaQuery = useQuery({
    queryKey: ['douban', 'tv', '短剧'],
    queryFn: ({ signal }) => api.douban('tv', '短剧', 0, 20, signal),
    enabled: needShortDrama,
    staleTime: RECOMMEND_STALE_MS,
  });

  const animeQuery = useQuery({
    queryKey: ['bangumi', 'calendar'],
    queryFn: ({ signal }) => api.bangumiCalendar(signal),
    enabled: needAnime,
    staleTime: RECOMMEND_STALE_MS,
  });

  const mapDoubanItems = (items?: DoubanItem[]): NetflixRowCardItem[] => {
    if (!items) return [];
    return items.map((i, idx) => ({
      id: `${i.id || i.title}_${idx}`,
      title: i.title,
      cover: i.cover,
      rate: i.rating,
    }));
  };

  // 继续观看：点击直接携带精确源、集数与秒级进度进入播放页续播，而非重新搜索
  const historyItems: NetflixRowCardItem[] = (historyEntries || []).map((h) => {
    const progress = h.duration > 0 ? (h.playbackPosition / h.duration) * 100 : 0;
    const posText = h.playbackPosition > 5 ? ` · ${formatTime(h.playbackPosition)}` : '';
    return {
      id: h.id,
      title: h.title,
      cover: h.pic || '',
      progressPercent: progress,
      episodeTitle: `第 ${h.episodeIndex + 1} 集${posText}`,
      onActivate: () => {
        router.push(
          buildWatchUrl({
            sourceKey: h.sourceKey,
            vodId: h.vodId,
            index: h.episodeIndex,
            position: h.playbackPosition > 5 ? Math.floor(h.playbackPosition) : undefined,
            title: h.title,
            sourceUrl: h.sourceUrl,
          })
        );
      },
    };
  });

  const animeDays = animeQuery.data?.days || [];
  const animeItems: NetflixRowCardItem[] = animeDays
    .flatMap((d) => d.items)
    .slice(0, 24)
    .map((a, idx) => ({
      id: `${a.id || a.title}_${idx}`,
      title: a.title,
      cover: a.cover,
      rate: a.rating,
    }));

  const heroCandidates: DoubanItem[] = (() => {
    if (useHotListOverview) {
      return [
        ...(hotTeleplayQuery.data?.items || []),
        ...(hotMovieWeeklyQuery.data?.items || []),
      ].filter((item) => Boolean(item.cover));
    }
    if (useBangumiOverview) {
      return animeDays.flatMap((d) => d.items).filter((item) => Boolean(item.cover));
    }
    return [
      ...(movieTrendingQuery.data?.items || []),
      ...(tvTrendingQuery.data?.items || []),
    ].filter((item) => Boolean(item.cover));
  })();

  if (!doubanEnabled && historyItems.length === 0) {
    return (
      <div className="pt-32 pb-20 max-w-xl mx-auto px-4 text-center">
        <p className="text-muted text-sm">首页推荐已在设置中关闭，点击右上角搜索图标可直接检索全网片源。</p>
      </div>
    );
  }

  return (
    <div className="w-full pb-20">
      {isHomeOverview && doubanEnabled && verified && (
        <NetflixHero
          items={heroCandidates.slice(0, 8)}
          onPlay={(title) => onPick(title)}
        />
      )}

      <div className={isHomeOverview && doubanEnabled && verified ? '-mt-4 sm:-mt-16 relative z-30' : 'pt-28 md:pt-24'}>
        {(!cat || cat === 'all') && historyItems.length > 0 && (
          <NetflixRow
            title="继续观看"
            subtitle="从上次暂停的位置秒级续播"
            items={historyItems}
            onPick={onPick}
          />
        )}

        {/* 首页总览 · 影视热榜模式（默认） */}
        {useHotListOverview && (
          <>
            <NetflixRow
              title="全网热播剧榜"
              subtitle="实时追踪高热度在播剧集"
              items={mapDoubanItems(hotTeleplayQuery.data?.items)}
              onPick={onPick}
            />
            <NetflixRow
              title="一周口碑电影榜"
              subtitle="豆瓣高口碑院线与佳片周榜"
              items={mapDoubanItems(hotMovieWeeklyQuery.data?.items)}
              onPick={onPick}
            />
            <NetflixRow
              title="华语口碑剧集榜"
              subtitle="近期高分国产与港台剧集"
              items={mapDoubanItems(hotTvChineseQuery.data?.items)}
              onPick={onPick}
            />
            <NetflixRow
              title="全球口碑剧集榜"
              subtitle="精选欧美日韩热门剧集"
              items={mapDoubanItems(hotTvGlobalQuery.data?.items)}
              onPick={onPick}
            />
          </>
        )}

        {/* 首页总览 · Bangumi 新番模式 */}
        {useBangumiOverview &&
          animeDays.map((day) => {
            const weekdayName = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'][day.weekday] || '每日';
            return (
              <NetflixRow
                key={day.weekday}
                title={`${weekdayName}放送`}
                subtitle="Bangumi 每日动画放送日历"
                items={mapDoubanItems(day.items)}
                onPick={onPick}
              />
            );
          })}

        {/* 电影分类视图 / 豆瓣首页模式 */}
        {(cat === 'movie' || useDoubanOverview) && (
          <>
            <NetflixRow
              title="今日热映电影"
              subtitle="全网热度最高的院线与流媒体电影"
              items={mapDoubanItems(movieTrendingQuery.data?.items)}
              onPick={onPick}
            />
            <NetflixRow
              title="豆瓣高分电影佳作"
              subtitle="口碑爆棚的殿堂级影片"
              items={mapDoubanItems(topRatedQuery.data?.items)}
              onPick={onPick}
            />
            {cat === 'movie' && (
              <NetflixRow
                title="硬核科幻 & 视觉盛宴"
                items={mapDoubanItems(scifiQuery.data?.items)}
                onPick={onPick}
              />
            )}
          </>
        )}

        {/* 剧集分类视图 / 豆瓣首页模式 */}
        {(cat === 'tv' || useDoubanOverview) && (
          <>
            <NetflixRow
              title="热播连续剧集"
              subtitle="正在热播的国产剧与亚洲剧集"
              items={mapDoubanItems(tvTrendingQuery.data?.items)}
              onPick={onPick}
            />
            {cat === 'tv' && (
              <NetflixRow
                title="精选欧美热剧"
                subtitle="高水准美剧与英剧推荐"
                items={mapDoubanItems(usTvQuery.data?.items)}
                onPick={onPick}
              />
            )}
          </>
        )}

        {/* 动漫分类视图 / 非纯 Bangumi 首页的番剧行 */}
        {(cat === 'anime' || (isHomeOverview && !useBangumiOverview)) && animeItems.length > 0 && (
          <NetflixRow
            title="当季新番放送"
            subtitle="Bangumi 日本动画每日更新日历"
            items={animeItems}
            onPick={onPick}
          />
        )}

        {/* 微短剧分类视图 / 豆瓣首页模式 */}
        {(cat === 'shortdrama' || useDoubanOverview) && (
          <NetflixRow
            title="热门微短剧专区"
            subtitle="快节奏、高能反转的热播短剧"
            items={mapDoubanItems(shortDramaQuery.data?.items)}
            onPick={onPick}
          />
        )}
      </div>
    </div>
  );
}
