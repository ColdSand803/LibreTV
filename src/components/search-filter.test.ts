import { describe, expect, it } from 'vitest';
import { getRecentYearOptions } from './search-filter';

describe('getRecentYearOptions', () => {
  it('按基准年份动态生成近四年与更早归档选项', () => {
    const { cutoffYear, options } = getRecentYearOptions(2026);
    expect(cutoffYear).toBe(2023);
    expect(options).toEqual([
      { label: '全部年份', value: 'all' },
      { label: '2026', value: '2026' },
      { label: '2025', value: '2025' },
      { label: '2024', value: '2024' },
      { label: '2023', value: '2023' },
      { label: '2022及更早', value: 'earlier' },
    ]);
  });
});
