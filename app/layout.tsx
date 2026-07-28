import './globals.css';
import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'Movie Matcher',
  description: 'Swipe with your friends until everyone agrees on something to watch.',
};

export const viewport: Viewport = {
  themeColor: '#0d0b14',
  width: 'device-width',
  initialScale: 1,
  // No maximumScale -- blocking pinch-zoom fails WCAG 1.4.4, and the gesture
  // conflict it was there to solve is already handled by touch-action: pan-y
  // on the draggable card.
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
