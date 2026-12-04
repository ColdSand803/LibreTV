'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Header, requestShowSettings } from '@/components/header';
import { NetflixHome } from '@/components/netflix-home';
import { AggregatedCard, aggregateResults } from '@/components/video-card';
import { useAppStore, resolveSource, isInDisabledSubscription, isSourceDisabled } from '@/lib/store';
import { api } from '@/lib/client-api';
import type { SearchResultItem, SourceSearchOutcome } from '@/lib/types';
import { formatDisableTtl, validateSourceUrl } from '@/lib/utils';
import { useToast } from '@/components/toast';
import { EmptyState } from '@/components/states';
import { SearchFilter, filterAggregatedGroups, type SearchFilterState } from '@/components/search-filter';
import { SiteFooter } from '@/components/site-footer';

const DetailModal = dynamic(
  () => import('@/components/detail-modal').then((m) => m.DetailModal),
  { ssr: false }
);

/** 搜索结果分批渲染批次 */
const RESULT_PAGE_SIZE = 60;
/** 流式结果节流刷屏间隔（避免几十个源逐条到达触发数十次全树重渲染） */
const STREAM_FLUSH_MS = 100;

export default function HomePage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-page" />}>
      <HomeContent />
    </Suspense>
  );
}

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { toast } = useToast();
  const urlQuery = searchParams.get('s') || '';

  // 细粒度订阅 store：无关状态（如画质探测写回 qualityMap）不触发首页重渲染
  const hydrated = useAppStore((s) => s._hydrated);
  const selectedKeys = useAppStore((s) => s.selectedKeys);
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const sourceHealth = useAppStore((s) => s.sourceHealth);
  const subscriptions = useAppStore((s) => s.subscriptions);
  const yellowFilter = useAppStore((s) => s.yellowFilter);

  const [detailItem, setDetailItem] = useState<SearchResultItem | null>(null);
  const [detailGroupItems, setDetailGroupItems] = useState<SearchResultItem[] | undefined>(undefined);
  const [streamedOutcomes, setStreamedOutcomes] = useState<SourceSearchOutcome[]>([]);

  const sourceName = useCallback(
    (key: string) =>
      customAPIs.find((a) => a.key === key)?.name ??
      envSources.find((a) => a.key === key)?.name ??
      key,
    [customAPIs, envSources]
  );

  const selectedSources = useMemo(() => {
    const seen = new Set<string>();
    const slice = { customAPIs, envSources, sourceHealth, subscriptions };
    return selectedKeys
      .map((key) => resolveSource(slice, key))
      .filter((s): s is NonNullable<typeof s> => {
        if (!s || !validateSourceUrl(s.url) || seen.has(s.key)) return false;
        seen.add(s.key);
        return true;
      })
      .filter((s) => !isSourceDisabled(slice, s.key))
      .filter((s) => !isInDisabledSubscription(slice, s.key));
  }, [selectedKeys, customAPIs, envSources, sourceHealth, subscriptions]);

  const disabledSources = useMemo(
    () => selectedKeys.filter((key) => isSourceDisabled({ sourceHealth }, key)),
    [selectedKeys, sourceHealth]
  );
  const offSubscriptionSources = useMemo(
    () =>
      selectedKeys.filter(
        (key) => !isSourceDisabled({ sourceHealth }, key) && isInDisabledSubscription({ subscriptions }, key)
      ),
    [selectedKeys, sourceHealth, subscriptions]
  );

  // 用稳定 ref 持有最新可用源快照；queryKey 只跟用户主动勾选的 selectedKeys 走，
  // 防止搜索途中慢源触发自动停用时改变 queryKey 导致整轮流式搜索被 abort 重跑
  const selectedSourcesRef = useRef(selectedSources);
  selectedSourcesRef.current = selectedSources;

  const selectedKeySignature = useMemo(
    () => [...selectedKeys].sort().join(','),
    [selectedKeys]
  );

  const searchQuery = useQuery({
    queryKey: ['search', urlQuery, selectedKeySignature, yellowFilter],
    queryFn: async ({ signal }) => {
      const activeSources = selectedSourcesRef.current;
      setStreamedOutcomes([]);
      const pendingBatch: SourceSearchOutcome[] = [];
      let flushTimer: ReturnType<typeof setTimeout> | null = null;

      const flushPending = () => {
        flushTimer = null;
        if (pendingBatch.length === 0) return;
        const batch = pendingBatch.splice(0);
        setStreamedOutcomes((prev) => [...prev, ...batch]);
        for (const ev of useAppStore.getState().recordSourceHealth(batch)) {
          toast(
            ev.permanent
              ? `「${sourceName(ev.key)}」多次失败，已停止参与搜索，可在设置中恢复`
              : `「${sourceName(ev.key)}」连续超时/失败，已停用 ${formatDisableTtl(ev.ttlMs ?? 0)}`,
            'warning'
          );
        }
      };

      try {
        return await api.search(urlQuery.slice(0, 100), activeSources, yellowFilter, {
          signal,
          onSource: (outcome: SourceSearchOutcome) => {
            pendingBatch.push(outcome);
            if (!flushTimer) {
              flushTimer = setTimeout(flushPending, STREAM_FLUSH_MS);
            }
          },
        });
      } finally {
        if (flushTimer) clearTimeout(flushTimer);
        flushPending();
      }
    },
    enabled: hydrated && Boolean(urlQuery) && selectedSources.length > 0,
    staleTime: 300_000,
  });

  const runSearch = (q: string) => {
    const query = q.trim().slice(0, 100);
    if (!query) {
      toast('请输入搜索内容', 'info');
      return;
    }
    if (selectedSources.length === 0) {
      toast('请先在右上角设置中启用采集源', 'warning');
      requestShowSettings();
      return;
    }
    router.push(`/?s=${encodeURIComponent(query)}`, { scroll: false });
  };

  const isSearching = Boolean(urlQuery) && (!hydrated || (searchQuery.isFetching && !searchQuery.data));
  const streamedList = useMemo(
    () => streamedOutcomes.flatMap((o) => o.list),
    [streamedOutcomes]
  );
  const list = useMemo(
    () => searchQuery.data?.list ?? (isSearching ? streamedList : []),
    [searchQuery.data, isSearching, streamedList]
  );

  const failures =
    searchQuery.data?.failures ??
    streamedOutcomes
      .filter((o) => !o.ok)
      .map((o) => ({ sourceKey: o.sourceKey, error: o.error || '请求失败', timedOut: o.timedOut }));

  const groups = useMemo(() => aggregateResults(list), [list]);
  const [filters, setFilters] = useState<SearchFilterState>({
    type: 'all',
    year: 'all',
    multiOnly: false,
  });
  const filteredGroups = useMemo(
    () => filterAggregatedGroups(groups, filters),
    [groups, filters]
  );
  const [visibleCount, setVisibleCount] = useState(RESULT_PAGE_SIZE);
  const visibleGroups = useMemo(() => filteredGroups.slice(0, visibleCount), [filteredGroups, visibleCount]);
  useEffect(() => setVisibleCount(RESULT_PAGE_SIZE), [urlQuery, filters]);

  return (
    <div className="min-h-screen bg-page text-content flex flex-col selection:bg-red-600 selection:text-white">
      <Header />

      <main className="flex-1 w-full">
        {!urlQuery ? (
          <NetflixHome onPick={runSearch} />
        ) : (
          <div className="pt-28 md:pt-24 max-w-7xl mx-auto px-4 sm:px-8 pb-16">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 pb-4 border-b border-line">
              <div>
                <div className="flex items-center gap-3">
                  <h1 className="text-xl sm:text-2xl font-bold text-content">
                    “<span className="text-accent">{urlQuery}</span>” 的搜索结果
                  </h1>
                  {groups.length > 0 && (
                    <span className="text-xs bg-chip text-muted px-2.5 py-0.5 rounded-full font-medium">
                      共 {filteredGroups.length} 部
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted mt-1">
                  已匹配全网聚合片源，支持跨线路画质对比与无缝切换
                </p>
              </div>

              <div className="flex items-center gap-2">
                <Link
                  href="/"
                  className="btn-ghost btn-sm"
                >
                  返回主页
                </Link>
              </div>
            </div>

            {failures.length > 0 && (
              <div className="mb-4 text-xs text-muted bg-surface border border-line rounded-lg p-3 flex flex-wrap gap-2">
                <span className="text-faint">部分源未响应：</span>
                {failures.map((f) => (
                  <span key={f.sourceKey} className="text-muted bg-chip px-2 py-0.5 rounded">
                    {sourceName(f.sourceKey)} ({f.timedOut ? '超时' : f.error})
                  </span>
                ))}
              </div>
            )}

            {disabledSources.length > 0 && (
              <div className="mb-4 text-xs text-muted bg-surface border border-line rounded-lg px-3 py-2">
                {disabledSources.length} 个源处于暂停保护状态：{disabledSources.map((k) => sourceName(k)).join('、')}
              </div>
            )}
            {offSubscriptionSources.length > 0 && (
              <div className="mb-4 text-xs text-muted bg-surface border border-line rounded-lg px-3 py-2">
                {offSubscriptionSources.length} 个源所属订阅已关闭，本次搜索已跳过：{offSubscriptionSources.map((k) => sourceName(k)).join('、')}
              </div>
            )}
            {groups.length > 0 && (
              <SearchFilter groups={groups} filters={filters} onChange={setFilters} />
            )}

            {!hydrated ? (
              <ResultsSkeleton />
            ) : selectedSources.length === 0 ? (
              <div className="text-center py-20 text-muted">
                <p className="mb-4">当前未启用任何点播采集源</p>
                <button
                  type="button"
                  onClick={requestShowSettings}
                  className="btn-netflix-red text-sm cursor-pointer"
                >
                  打开设置启用采集源
                </button>
              </div>
            ) : list.length > 0 ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4 items-start">
                  {visibleGroups.map((group) => (
                    <AggregatedCard
                      key={group.key}
                      group={group}
                      onOpen={(item, allItems) => {
                        setDetailItem(item);
                        setDetailGroupItems(allItems);
                      }}
                      sources={selectedSources}
                    />
                  ))}
                </div>

                {filteredGroups.length > visibleCount && (
                  <div className="flex justify-center mt-10">
                    <button
                      className="btn-ghost px-6 py-2.5 font-medium cursor-pointer shadow-sm"
                      onClick={() => setVisibleCount((v) => v + RESULT_PAGE_SIZE)}
                    >
                      加载更多影片（还有 {filteredGroups.length - visibleCount} 部）
                    </button>
                  </div>
                )}
              </>
            ) : isSearching ? (
              <ResultsSkeleton />
            ) : (
              <EmptyState
                icon="search"
                title="未找到相关影视资源"
                description="请尝试其他关键词或在右上角设置中检查启用的点播源"
                className="!py-20"
              />
            )}
          </div>
        )}
      </main>

      <SiteFooter />

      {detailItem && (
        <DetailModal
          item={detailItem}
          groupItems={detailGroupItems}
          onClose={() => {
            setDetailItem(null);
            setDetailGroupItems(undefined);
          }}
        />
      )}
    </div>
  );
}

/** 骨架屏与横向 AggregatedCard 几何尺寸严格一致，消除流式结果到达时的布局跳变（CLS） */
function ResultsSkeleton() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="card flex h-[158px] sm:h-[180px] overflow-hidden">
          <div className="w-[105px] sm:w-[120px] shrink-0 bg-chip animate-pulse" />
          <div className="flex-1 p-2.5 flex flex-col justify-between">
            <div className="space-y-2">
              <div className="h-4 w-3/4 rounded bg-chip animate-pulse" />
              <div className="h-3.5 w-1/2 rounded bg-chip animate-pulse" />
              <div className="h-3 w-full rounded bg-chip animate-pulse" />
            </div>
            <div className="h-4 w-1/3 rounded bg-chip animate-pulse" />
          </div>
        </div>
      ))}
    </div>
  );
}
