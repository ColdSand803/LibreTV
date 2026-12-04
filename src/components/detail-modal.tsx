'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import type { SearchResultItem } from '@/lib/types';
import { buildWatchUrl, cn } from '@/lib/utils';
import { formatRemarks } from '@/lib/remarks';
import { useAppStore, resolveSource } from '@/lib/store';
import { useToast } from './toast';
import { addSearchHistory } from '@/lib/db';
import { copyToClipboard } from '@/lib/clipboard';
import { ErrorState, LoadingState } from './states';
import { useFocusTrap } from './use-focus-trap';
import { EpisodePagination } from './episode-pagination';
import { SmartImage } from './smart-image';

/**
 * Netflix 风格沉浸式详情弹窗：
 * - 细粒度订阅 store，避免后台画质探测/源健康度写回打断详情加载；
 * - 复用与 /watch 相同的 React Query key（['detail', sourceKey, vodId, source.url]），点击播放零二次请求；
 * - 支持 Esc 关闭与焦点陷阱。
 */
export function DetailModal({
  item,
  groupItems,
  onClose,
}: {
  item: SearchResultItem | null;
  groupItems?: SearchResultItem[];
  onClose: () => void;
}) {
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const router = useRouter();
  const { toast } = useToast();
  const [activeItem, setActiveItem] = useState<SearchResultItem | null>(item);
  const [reversed, setReversed] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const currentTarget = activeItem || item;

  useEffect(() => {
    setActiveItem(item);
    setReversed(false);
  }, [item]);

  useFocusTrap(Boolean(item), panelRef);

  useEffect(() => {
    setPosterFailed(false);
  }, [currentTarget?.pic, imageProxyMode, customImageProxy]);

  useEffect(() => {
    if (!item) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [item, onClose]);

  const source = useMemo(() => {
    if (!currentTarget) return undefined;
    return resolveSource(
      { customAPIs, envSources },
      currentTarget.sourceKey,
      {
        url: currentTarget.sourceUrl,
        name: currentTarget.sourceName,
      }
    );
  }, [currentTarget, customAPIs, envSources]);

  const detailQuery = useQuery({
    queryKey: ['detail', currentTarget?.sourceKey ?? '', currentTarget?.vodId ?? '', source?.url],
    queryFn: ({ signal }) => api.detail(currentTarget!.vodId, source!, signal),
    enabled: Boolean(currentTarget && source),
    staleTime: 5 * 60_000,
  });

  if (!currentTarget) return null;

  const detail = detailQuery.data ?? null;
  const rawEpisodes = detail?.episodes ?? [];
  const info = detail?.videoInfo;
  const missingSourceError = !source ? '点播源配置不存在（可能已被删除），请在设置中重新添加' : '';
  const errorMessage =
    missingSourceError ||
    (detailQuery.error instanceof Error ? detailQuery.error.message : detailQuery.isError ? '获取剧集详情失败' : '');

  const play = (index: number) => {
    if (!detail || !detail.episodes[index]) return;
    addSearchHistory(currentTarget.name).catch(() => {});
    router.push(
      buildWatchUrl({
        sourceKey: currentTarget.sourceKey,
        vodId: currentTarget.vodId,
        index,
        title: currentTarget.name,
        sourceUrl: currentTarget.sourceUrl,
      })
    );
  };

  const copyLinks = async () => {
    if (!detail) return;
    const ok = await copyToClipboard(detail.episodes.join('\n'));
    if (ok) toast('播放链接已复制', 'success');
    else toast('复制失败，请检查浏览器权限', 'error');
  };

  const remarks = formatRemarks(info?.remarks);
  const metaRows = [
    info?.typeName && ['类型', info.typeName],
    info?.year && ['年份', info.year],
    info?.area && ['地区', info.area],
    info?.director && ['导演', info.director],
    info?.actor && ['主演', info.actor],
    remarks && ['状态', remarks],
  ].filter(Boolean) as [string, string][];

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto bg-black/85 p-3 sm:p-6 backdrop-blur-sm animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="bg-[#181818] border border-zinc-800 text-white rounded-xl w-full max-w-3xl shadow-2xl overflow-hidden animate-slide-up outline-none my-auto max-h-[90vh] flex flex-col"
        role="dialog"
        aria-modal="true"
        aria-label={`${currentTarget.name} 详情`}
      >
        <div className="relative h-44 sm:h-64 bg-zinc-900 shrink-0 overflow-hidden">
          {currentTarget.pic && !posterFailed && (
            <SmartImage
              url={currentTarget.pic}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt={currentTarget.name}
              onExhausted={() => setPosterFailed(true)}
              className="absolute inset-0 w-full h-full object-cover brightness-75 scale-105"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#181818] via-[#181818]/60 to-black/30" />

          <button
            className="absolute top-4 right-4 w-9 h-9 rounded-full bg-black/60 hover:bg-black/90 text-white flex items-center justify-center backdrop-blur-sm transition-colors z-20 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            onClick={onClose}
            aria-label="关闭"
          >
            ✕
          </button>

          <div className="absolute bottom-3 left-4 right-4 sm:bottom-4 sm:left-6 sm:right-6 z-10 flex flex-col sm:flex-row sm:items-end justify-between gap-2 sm:gap-3">
            <div className="min-w-0">
              <span className="text-[11px] font-bold text-red-500 uppercase tracking-widest bg-red-950/80 border border-red-800/40 px-2 py-0.5 rounded">
                {currentTarget.sourceName}
              </span>
              <h2 className="text-lg sm:text-3xl font-black text-white mt-0.5 sm:mt-1 drop-shadow-md truncate">
                {currentTarget.name}
              </h2>
            </div>

            {rawEpisodes.length > 0 && (
              <button
                onClick={() => play(0)}
                className="btn-netflix-play text-xs sm:text-sm px-4 sm:px-5 py-1.5 sm:py-2 shrink-0 cursor-pointer self-start sm:self-auto"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5 text-black">
                  <path d="M8 5v14l11-7z" />
                </svg>
                <span>播放第 1 集</span>
              </button>
            )}
          </div>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-4 sm:space-y-6 scrollbar-thin">
          {groupItems && groupItems.length > 1 && (
            <div className="bg-zinc-900/80 p-3 rounded-xl border border-zinc-800/80">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-xs font-semibold text-zinc-300 flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5 text-red-500" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z" />
                  </svg>
                  选择播放线路
                </span>
                <span className="text-[11px] text-zinc-500">共 {groupItems.length} 个可用来源</span>
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto no-scrollbar py-0.5">
                {groupItems.map((gi) => {
                  const isCurrent =
                    gi.sourceKey === currentTarget.sourceKey && String(gi.vodId) === String(currentTarget.vodId);
                  return (
                    <button
                      key={`${gi.sourceKey}_${gi.vodId}`}
                      type="button"
                      onClick={() => !isCurrent && setActiveItem(gi)}
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer truncate max-w-[150px] border',
                        isCurrent
                          ? 'bg-[#E50914] text-white border-red-600 font-bold shadow-sm'
                          : 'bg-zinc-800/80 text-zinc-300 border-zinc-700/60 hover:bg-zinc-700 hover:text-white'
                      )}
                      title={`${gi.sourceName} (${gi.remarks || '正片'})`}
                    >
                      {gi.sourceName}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {detailQuery.isLoading && <LoadingState label="正在从采集站解析剧集与线路..." />}
          {!detailQuery.isLoading && errorMessage && (
            <ErrorState message={errorMessage} onRetry={source ? () => void detailQuery.refetch() : undefined} />
          )}
          {!detailQuery.isLoading && !errorMessage && detail && (
            <>
              <div className="space-y-3">
                {metaRows.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                    {metaRows.map(([k, v]) => (
                      <div key={k} className="truncate">
                        <span className="text-zinc-500 font-medium">{k}：</span>
                        <span className="text-zinc-300">{v}</span>
                      </div>
                    ))}
                  </div>
                )}
                {info?.desc && (
                  <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed bg-zinc-900/60 p-3 rounded-lg border border-zinc-800/60">
                    {info.desc}
                  </p>
                )}
              </div>

              {rawEpisodes.length > 0 ? (
                <div>
                  <div className="flex items-center justify-between gap-2 mb-3 pb-2 border-b border-zinc-800">
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-bold text-white">选集播放</h3>
                      <span className="text-xs text-zinc-500">共 {rawEpisodes.length} 集</span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs transition-colors cursor-pointer"
                        onClick={() => setReversed((v) => !v)}
                        title="正序/倒序排列"
                      >
                        {reversed ? '倒序' : '正序'}
                      </button>
                      <button
                        className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs transition-colors cursor-pointer"
                        onClick={copyLinks}
                        title="复制全部播放链接"
                      >
                        复制链接
                      </button>
                    </div>
                  </div>

                  <EpisodePagination
                    totalEpisodes={rawEpisodes.length}
                    currentIndex={0}
                    reversed={reversed}
                    episodesPerPage={30}
                    onSelect={(index) => play(index)}
                  />
                </div>
              ) : (
                <div className="text-center py-6 text-zinc-500 text-xs">
                  该源未解析到可用播放链接，可尝试更换其他来源
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
