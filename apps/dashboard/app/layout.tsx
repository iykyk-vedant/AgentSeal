import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'AgentSeal — Human-reviewed coding agents',
  description: 'Run coding agents in a bounded workspace, review independent evidence, and approve changes before they reach your local project.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
