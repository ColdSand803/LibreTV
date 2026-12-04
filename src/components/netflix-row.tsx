'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '@/lib/store';
import { SmartImage } from './smart-image';

export interface NetflixRowCardItem {
  id: string | number;
  title: string;
  cover: string;
  rate?: string;
  year?: string;
  remarks?: string;
  progressPercent?: number;
  episodeTitle?: string;
  /** 自定义点击动作（如「继续观看」直接恢复播放，不走重搜） */
  onActivate?: () => void;
}

interface NetflixRowProps {
  title: string;
  items: NetflixRowCardItem[];
  onPick: (title: string) => void;
  subtitle?: string;
}

export function NetflixRow({ title, items, onPick, subtitle }: NetflixRowProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showLeftArrow, setShowLeftArrow] = useState(false);
  const [showRightArrow, setShowRightArrow] = useState(false);

  const updateArrows = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    setShowLeftArrow(scrollLeft > 20);
    setShowRightArrow(scrollLeft < scrollWidth - clientWidth - 20);
  }, []);

  useEffect(() => {
    updateArrows();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateArrows);
    ro.observe(el);
    return () => ro.disconnect();
  }, [items.length, updateArrows]);

  if (!items || items.length === 0) return null;

  const slide = (direction: 'left' | 'right') => {
    if (!scrollRef.current) return;
    const { clientWidth } = scrollRef.current;
    const scrollAmount = direction === 'left' ? -clientWidth * 0.75 : clientWidth * 0.75;
    scrollRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
  };

  return (
    <div className="relative group mb-6 sm:mb-8 select-none">
      <div className="px-4 sm:px-12 mb-2 flex items-baseline gap-2 sm:gap-3">
        <h2 className="text-base sm:text-xl font-bold text-content tracking-wide group-hover:text-accent transition-colors flex items-center gap-1.5">
          <span>{title}</span>
          <span className="text-accent text-xs font-bold opacity-0 group-hover:opacity-100 transition-opacity">
            ›
          </span>
        </h2>
        {subtitle && <span className="text-[11px] sm:text-xs text-muted font-normal truncate max-w-[55%]">{subtitle}</span>}
      </div>

      <div className="relative">
        {showLeftArrow && (
          <button
            type="button"
            onClick={() => slide('left')}
            className="hidden sm:flex absolute left-0 top-0 bottom-0 z-30 w-10 sm:w-12 bg-black/60 hover:bg-black/85 text-white items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity backdrop-blur-sm cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            aria-label="向前滑动"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="w-6 h-6">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
        )}

        <div
          ref={scrollRef}
          onScroll={updateArrows}
          className="flex gap-2.5 sm:gap-4 overflow-x-auto no-scrollbar scroll-smooth px-4 sm:px-12 py-2 sm:py-3"
        >
          {items.map((item) => (
            <NetflixCard key={item.id} item={item} onPick={onPick} />
          ))}
        </div>

        {showRightArrow && (
          <button
            type="button"
            onClick={() => slide('right')}
            className="hidden sm:flex absolute right-0 top-0 bottom-0 z-30 w-10 sm:w-12 bg-black/60 hover:bg-black/85 text-white items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity backdrop-blur-sm cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            aria-label="向后滑动"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="w-6 h-6">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

function NetflixCard({ item, onPick }: { item: NetflixRowCardItem; onPick: (title: string) => void }) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [item.cover, imageProxyMode, customImageProxy]);

  const activate = () => {
    if (item.onActivate) item.onActivate();
    else onPick(item.title);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={item.episodeTitle ? `${item.title}，${item.episodeTitle}` : item.title}
      onClick={activate}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      }}
      className="shrink-0 w-28 sm:w-44 md:w-48 cursor-pointer group/card relative rounded-md overflow-hidden bg-card border border-line transition-all duration-300 hover:scale-105 hover:z-20 hover:shadow-[0_8px_25px_rgba(0,0,0,0.6)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:scale-105 focus-visible:z-20"
    >
      <div className="relative aspect-[2/3] w-full bg-chip overflow-hidden">
        {item.cover && !imgError ? (
          <SmartImage
            url={item.cover}
            mode={imageProxyMode}
            customProxy={customImageProxy}
            alt={item.title}
            onExhausted={() => setImgError(true)}
            className="w-full h-full object-cover transition-transform duration-500 group-hover/card:scale-105"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center p-2 text-center text-[10px] sm:text-xs text-faint bg-chip">
            {item.title}
          </div>
        )}

        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover/card:opacity-100 group-focus-visible/card:opacity-100 transition-opacity flex items-center justify-center">
          <div className="w-8 h-8 sm:w-11 sm:h-11 rounded-full bg-white/90 text-black flex items-center justify-center shadow-lg transform scale-75 group-hover/card:scale-100 group-focus-visible/card:scale-100 transition-transform">
            <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4 sm:w-6 sm:h-6 ml-0.5">
              <path d="M8 5v14l11-7z" />
            </svg>
          </div>
        </div>

        {item.rate && item.rate !== '0.0' && item.rate !== '0' && (
          <div className="absolute top-1 right-1 sm:top-1.5 sm:right-1.5 bg-black/75 backdrop-blur-sm text-amber-400 text-[10px] sm:text-[11px] font-bold px-1 sm:px-1.5 py-0.5 rounded shadow">
            ★ {item.rate}
          </div>
        )}

        {item.remarks && (
          <div className="absolute bottom-1 left-1 right-1 sm:bottom-1.5 sm:left-1.5 sm:right-1.5 truncate text-[9px] sm:text-[10px] text-zinc-200 bg-black/60 backdrop-blur-sm px-1 sm:px-1.5 py-0.5 rounded">
            {item.remarks}
          </div>
        )}

        {typeof item.progressPercent === 'number' && (
          <div className="absolute bottom-0 left-0 right-0 h-1 bg-zinc-700/80">
            <div
              className="h-full bg-[#E50914]"
              style={{ width: `${Math.min(100, Math.max(0, item.progressPercent))}%` }}
            />
          </div>
        )}
      </div>

      <div className="p-1.5 sm:p-2 bg-surface">
        <h3 className="text-xs sm:text-sm font-medium text-content truncate group-hover/card:text-accent transition-colors" title={item.title}>
          {item.title}
        </h3>
        {item.episodeTitle && (
          <p className="text-[10px] sm:text-[11px] text-muted truncate mt-0.5">{item.episodeTitle}</p>
        )}
      </div>
    </div>
  );
}
