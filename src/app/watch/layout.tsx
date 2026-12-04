import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: '在线播放',
};

export default function WatchLayout({ children }: { children: React.ReactNode }) {
  return children;
}
