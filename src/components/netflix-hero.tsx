'use client';

import { useEffect, useState } from 'react';
import { useAppStore } from '@/lib/store';
import type { DoubanItem } from '@/lib/types';
import { SmartImage } from './smart-image';

interface NetflixHeroProps {
  items: DoubanItem[];
  onPlay: (title: string) => void;
}

export function NetflixHero({ items, onPlay }: NetflixHeroProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [imgExhausted, setImgExhausted] = useState(false);
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);

  const safeLength = items?.length ?? 0;
  const normalizedIdx = safeLength > 0 ? currentIndex % safeLength : 0;
  const current = safeLength > 0 ? items[normalizedIdx] : undefined;

  useEffect(() => {
    setImgExhausted(false);
  }, [current?.cover, imageProxyMode, customImageProxy]);

  // 自动轮播（8s）：悬停/聚焦或开启减弱动画时暂停
  useEffect(() => {
    if (safeLength <= 1 || paused) return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const timer = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % safeLength);
    }, 8000);
    return () => clearInterval(timer);
  }, [safeLength, paused]);

  if (!items || safeLength === 0 || !current) {
    return (
      <div className="relative w-full h-[50vh] sm:h-[68vh] bg-gradient-to-b from-zinc-900 to-page flex items-center justify-center">
        <div className="animate-pulse text-zinc-500 text-sm">正在加载精选影视...</div>
      </div>
    );
  }

  const handleNext = () => {
    setCurrentIndex((prev) => (prev + 1) % safeLength);
  };

  const doubanSubjectUrl =
    current.id && /^\d+$/.test(String(current.id))
      ? `https://movie.douban.com/subject/${current.id}/`
      : undefined;

  return (
    <div
      className="relative w-full h-[56vh] sm:h-[74vh] lg:h-[80vh] overflow-hidden select-none bg-[#141414]"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {/* 氛围模糊背景层：避免竖版小图直接硬拉全屏造成马赛克失真 */}
      {current.cover && !imgExhausted && (
        <SmartImage
          key={`bg-${current.cover}`}
          url={current.cover}
          mode={imageProxyMode}
          customProxy={customImageProxy}
          alt=""
          loading="eager"
          fetchPriority="high"
          onExhausted={() => setImgExhausted(true)}
          className="absolute inset-0 w-full h-full object-cover object-center blur-xl sm:blur-2xl brightness-50 scale-110 pointer-events-none"
        />
      )}

      {/* 移动端居中清晰主图（低透明叠加） */}
      {current.cover && !imgExhausted && (
        <div className="sm:hidden absolute inset-x-0 top-12 bottom-16 flex justify-center pointer-events-none opacity-80">
          <SmartImage
            key={`mob-${current.cover}`}
            url={current.cover}
            mode={imageProxyMode}
            customProxy={customImageProxy}
            alt={current.title}
            loading="eager"
            className="h-full aspect-[2/3] object-cover rounded-lg shadow-2xl"
          />
        </div>
      )}

      {/* Netflix 经典三重渐变遮罩 */}
      <div className="absolute inset-0 netflix-vignette" />
      <div className="absolute inset-0 netflix-bottom-fade" />
      <div className="absolute inset-0 netflix-top-fade pointer-events-none" />

      {/* 桌面/平板端右侧高清竖版海报展示框（保证竖版封面 1:1 锐利呈现） */}
      {current.cover && !imgExhausted && (
        <div className="hidden sm:flex absolute right-12 lg:right-24 top-1/2 -translate-y-1/2 z-20 items-center">
          <div
            onClick={() => onPlay(current.title)}
            className="w-48 md:w-56 lg:w-64 aspect-[2/3] rounded-xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.85)] ring-1 ring-white/15 cursor-pointer transition-transform duration-500 hover:scale-[1.03]"
          >
            <SmartImage
              key={`card-${current.cover}`}
              url={current.cover}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt={current.title}
              loading="eager"
              fetchPriority="high"
              className="w-full h-full object-cover"
            />
          </div>
        </div>
      )}

      {/* 换一部轮播按钮 + 序号指示 */}
      <div className="absolute top-24 sm:top-auto sm:bottom-24 right-4 sm:right-12 z-30 flex items-center gap-2 sm:gap-3">
        <button
          type="button"
          onClick={handleNext}
          title="换一部推荐"
          aria-label="换一部推荐"
          className="h-8 w-8 sm:h-10 sm:w-10 rounded-full border border-white/40 bg-black/50 hover:bg-white/20 text-white flex items-center justify-center backdrop-blur-sm transition-transform active:rotate-180 duration-500 cursor-pointer shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4 sm:w-5 sm:h-5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        </button>

        <div className="bg-zinc-900/80 border-l-2 border-red-600 text-zinc-200 text-[10px] sm:text-xs px-2 sm:px-3 py-1 font-semibold backdrop-blur-sm shadow tabular-nums">
          {normalizedIdx + 1} / {safeLength}
        </div>
      </div>

      {/* 左侧主标题与操作区 */}
      <div className="absolute bottom-6 sm:bottom-24 left-4 sm:left-12 lg:left-16 right-4 sm:right-auto max-w-xl lg:max-w-2xl z-20 space-y-2 sm:space-y-4">
        <div className="flex items-center gap-1.5 sm:gap-2 animate-fade-in">
          <span className="w-4 h-4 sm:w-5 sm:h-5 bg-[#E50914] text-white font-black text-[10px] sm:text-xs flex items-center justify-center rounded-sm tracking-tighter">
            N
          </span>
          <span className="text-zinc-300 font-bold tracking-widest text-[10px] sm:text-xs uppercase">
            热门精选 · #{normalizedIdx + 1}
          </span>
        </div>

        <h1 className="text-2xl sm:text-5xl lg:text-6xl font-black text-white tracking-tight leading-tight drop-shadow-[0_4px_12px_rgba(0,0,0,0.9)] line-clamp-2">
          {current.title}
        </h1>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-[11px] sm:text-sm font-semibold">
          {current.rating && current.rating !== '0.0' && current.rating !== '0' && (
            <span className="text-amber-400 font-bold flex items-center gap-0.5">
              ★ 评分 {current.rating}
            </span>
          )}
          {typeof current.isTv === 'boolean' && (
            <span className="border border-white/40 text-zinc-200 px-1.5 py-0.5 rounded text-[10px] sm:text-xs">
              {current.isTv ? '剧集' : '电影'}
            </span>
          )}
          <span className="bg-red-600/90 text-white px-1.5 py-0.5 rounded text-[10px] sm:text-xs font-bold">
            多源聚合
          </span>
        </div>

        <p className="hidden sm:block text-zinc-300 text-sm sm:text-base leading-relaxed line-clamp-2 drop-shadow-[0_2px_4px_rgba(0,0,0,0.8)]">
          检索《{current.title}》全网可用片源，支持跨源画质探测、广告分片过滤与断点续播。
        </p>

        <div className="flex items-center gap-2.5 sm:gap-4 pt-1 sm:pt-2">
          <button
            type="button"
            onClick={() => onPlay(current.title)}
            className="btn-netflix-play text-xs sm:text-base px-5 sm:px-8 py-2 sm:py-3 cursor-pointer shrink-0"
            aria-label={`搜索并播放 ${current.title}`}
          >
            <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4 sm:w-6 sm:h-6 text-black">
              <path d="M8 5v14l11-7z" />
            </svg>
            <span>立即观看</span>
          </button>

          {doubanSubjectUrl && (
            <a
              href={doubanSubjectUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-netflix-info text-xs sm:text-base px-4 sm:px-6 py-2 sm:py-3 cursor-pointer shrink-0"
              aria-label={`在豆瓣查看 ${current.title}`}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="w-4 h-4 sm:w-5 sm:h-5">
                <circle cx="12" cy="12" r="10" />
                <path d="M12 16v-4" />
                <path d="M12 8h.01" />
              </svg>
              <span>影片资料</span>
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
