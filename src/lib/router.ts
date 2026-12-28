import { useCallback, useEffect, useState } from 'react';
import type { SourceChannel } from './db/types.ts';

export type AdminTab = 'quotes' | 'orders' | 'fabrics' | 'insights' | 'settings';

export type AppRoute =
  | { page: 'home' }
  | { page: 'track'; token: string }
  | { page: 'wholesale' }
  | { page: 'admin'; tab?: AdminTab }
  | { page: 'executive' }
  | { page: 'staff' }
  | { page: 'terms' }
  | { page: 'setup-guide' }
  | { page: 'fundi'; ticketId: string };

export function parsePathname(pathname: string): AppRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return { page: 'home' };
  if (clean === '/wholesale') return { page: 'wholesale' };
  if (clean === '/admin') {
    if (typeof window !== 'undefined') {
      const tabParam = new URLSearchParams(window.location.search).get('tab');
      if (
        tabParam === 'quotes' ||
        tabParam === 'orders' ||
        tabParam === 'fabrics' ||
        tabParam === 'insights' ||
        tabParam === 'settings'
      ) {
        return { page: 'admin', tab: tabParam };
      }
    }
    return { page: 'admin' };
  }
  if (clean === '/executive') return { page: 'executive' };
  if (clean === '/staff') return { page: 'staff' };
  if (clean === '/terms' || clean === '/privacy') return { page: 'terms' };
  if (clean === '/setup-guide' || clean === '/production-guide') return { page: 'setup-guide' };
  if (clean.startsWith('/track/')) {
    const token = decodeURIComponent(clean.slice('/track/'.length)).trim();
    return { page: 'track', token };
  }
  if (clean.startsWith('/fundi/')) {
    const ticketId = decodeURIComponent(clean.slice('/fundi/'.length)) || 'TKT-101';
    return { page: 'fundi', ticketId };
  }
  if (clean === '/track') return { page: 'track', token: '' };
  if (clean === '/fundi') return { page: 'fundi', ticketId: 'TKT-101' };
  return { page: 'home' };
}

export function useAtelierRouter() {
  const [path, setPath] = useState<string>(() => (typeof window !== 'undefined' ? window.location.pathname : '/'));

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((to: string, hash?: string) => {
    if (typeof window === 'undefined') return;
    if (window.location.pathname !== to) {
      window.history.pushState({}, '', to + (hash ? `#${hash}` : ''));
      setPath(to);
    }
    if (hash) {
      setTimeout(() => {
        const el = document.getElementById(hash);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  return {
    path,
    route: parsePathname(path),
    navigate,
  };
}

export function captureUtmSource(): SourceChannel {
  if (typeof window === 'undefined') return 'direct';
  const params = new URLSearchParams(window.location.search);
  const src = params.get('src')?.toLowerCase();
  const valid: Record<string, SourceChannel> = {
    tiktok: 'tiktok',
    tt: 'tiktok',
    google: 'google',
    gads: 'google',
    ig: 'instagram',
    instagram: 'instagram',
    whatsapp: 'whatsapp',
    wa: 'whatsapp',
    direct: 'direct',
  };
  if (src && valid[src]) {
    try {
      window.sessionStorage.setItem('alnoor_utm_src', valid[src]);
    } catch {
      // ignore storage failure
    }
    return valid[src];
  }
  try {
    const stored = window.sessionStorage.getItem('alnoor_utm_src') as SourceChannel | null;
    if (stored) return stored;
  } catch {
    // ignore
  }
  return 'direct';
}

export function formatKes(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString('en-KE')}`;
}
