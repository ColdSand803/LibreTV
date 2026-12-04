import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: '电视直播',
};

export default function LiveLayout({ children }: { children: React.ReactNode }) {
  return children;
}
