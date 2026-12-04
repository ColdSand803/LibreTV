'use client';

import { useMemo } from 'react';
import type { AggregatedGroup } from './video-card';
import { cn } from '@/lib/utils';

export interface SearchFilterState {
  type: string;
  year: string;
  multiOnly: boolean;
}

interface SearchFilterProps {
  groups: AggregatedGroup[];
  filters: SearchFilterState;
  onChange: (filters: SearchFilterState) => void;
}

const TYPE_OPTIONS = [
  { label: '全部类型', value: 'all' },
  { label: '电影', value: 'movie' },
  { label: '电视剧', value: 'tv' },
  { label: '动漫', value: 'anime' },
  { label: '综艺', value: 'variety' },
];

export function getRecentYearOptions(baseYear = new Date().getFullYear()) {
  const recent = [baseYear, baseYear - 1, baseYear - 2, baseYear - 3];
  return {
    cutoffYear: baseYear - 3,
    options: [
      { label: '全部年份', value: 'all' },
      ...recent.map((y) => ({ label: String(y), value: String(y) })),
      { label: `${baseYear - 4}及更早`, value: 'earlier' },
    ],
  };
}

/**
 * 搜索结果多维过滤器：
 * 支持按影视类型、动态年份和多线路来源秒级过滤聚合结果
 */
export function SearchFilter({ groups, filters, onChange }: SearchFilterProps) {
  const { options: yearOptions } = useMemo(() => getRecentYearOptions(), []);

  const counts = useMemo(() => {
    const res = { all: groups.length, multi: 0, movie: 0, tv: 0, anime: 0, variety: 0 };
    for (const g of groups) {
      if (g.items.length > 1) res.multi++;
      const t = g.typeName || '';
      if (t.includes('电影') || t.includes('动作') || t.includes('喜剧') || t.includes('科幻')) {
        res.movie++;
      } else if (t.includes('剧') || t.includes('国产') || t.includes('美剧') || t.includes('韩剧')) {
        res.tv++;
      } else if (t.includes('动画') || t.includes('动漫') || t.includes('番')) {
        res.anime++;
      } else if (t.includes('综艺')) {
        res.variety++;
      }
    }
    return res;
  }, [groups]);

  const hasActiveFilters = filters.type !== 'all' || filters.year !== 'all' || filters.multiOnly;

  return (
    <div className="mb-6 p-3 sm:p-4 rounded-xl bg-surface/90 border border-line space-y-3 select-none">
      <div className="flex flex-wrap items-center gap-2 sm:gap-4 text-xs">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
          <span className="text-faint font-medium shrink-0 mr-1">类型:</span>
          {TYPE_OPTIONS.map((opt) => {
            const active = filters.type === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onChange({ ...filters, type: opt.value })}
                className={cn(
                  'px-2.5 py-1 rounded-full shrink-0 transition-colors font-medium cursor-pointer',
                  active
                    ? 'bg-accent text-on-accent shadow-sm'
                    : 'bg-chip text-muted hover:bg-hover hover:text-content'
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
          <span className="text-faint font-medium shrink-0 mr-1">年份:</span>
          {yearOptions.map((opt) => {
            const active = filters.year === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onChange({ ...filters, year: opt.value })}
                className={cn(
                  'px-2.5 py-1 rounded-full shrink-0 transition-colors font-medium cursor-pointer',
                  active
                    ? 'bg-accent text-on-accent shadow-sm'
                    : 'bg-chip text-muted hover:bg-hover hover:text-content'
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-3 ml-auto shrink-0 pt-1 sm:pt-0">
          <label className="flex items-center gap-1.5 text-muted hover:text-content cursor-pointer">
            <input
              type="checkbox"
              className="rounded accent-[#E50914] cursor-pointer"
              checked={filters.multiOnly}
              onChange={(e) => onChange({ ...filters, multiOnly: e.target.checked })}
            />
            <span>多线路聚合 ({counts.multi})</span>
          </label>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => onChange({ type: 'all', year: 'all', multiOnly: false })}
              className="text-accent hover:text-accent-hover transition-colors cursor-pointer"
            >
              重置筛选
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * 工具函数：应用筛选条件过滤结果
 */
export function filterAggregatedGroups(
  groups: AggregatedGroup[],
  filters: SearchFilterState,
  baseYear = new Date().getFullYear()
): AggregatedGroup[] {
  const { cutoffYear } = getRecentYearOptions(baseYear);
  return groups.filter((g) => {
    if (filters.multiOnly && g.items.length <= 1) {
      return false;
    }

    if (filters.type !== 'all') {
      const t = g.typeName || '';
      if (filters.type === 'movie' && !t.includes('电影') && !t.includes('动作') && !t.includes('喜剧') && !t.includes('科幻')) {
        return false;
      }
      if (filters.type === 'tv' && !t.includes('剧') && !t.includes('国产') && !t.includes('美剧') && !t.includes('韩剧')) {
        return false;
      }
      if (filters.type === 'anime' && !t.includes('动画') && !t.includes('动漫') && !t.includes('番')) {
        return false;
      }
      if (filters.type === 'variety' && !t.includes('综艺')) {
        return false;
      }
    }

    if (filters.year !== 'all') {
      const y = parseInt(g.year || '0', 10);
      if (filters.year === 'earlier') {
        if (y <= 0 || y >= cutoffYear) return false;
      } else {
        const targetYear = parseInt(filters.year, 10);
        if (Number.isFinite(targetYear) && y !== targetYear) return false;
      }
    }

    return true;
  });
}
