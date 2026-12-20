import React from 'react';
import type { AppRoute } from '../../lib/router.ts';

interface AtelierShellProps {
  route: AppRoute;
  navigate: (to: string, hash?: string) => void;
  onOpenTradeGate: () => void;
  children: React.ReactNode;
}

export function AtelierShell({ route, navigate, onOpenTradeGate, children }: AtelierShellProps) {
  const activePage = route.page;

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg-alabaster)] text-[var(--ink-primary)]">
      {/* Strict 3-Zone Top Header */}
      <header className="sticky top-0 z-40 border-b border-[var(--border-hairline)] bg-[var(--glass-alabaster)] backdrop-blur-md no-print">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--accent-brass)]"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M3 4H21" stroke="#B8925A" strokeWidth="2" strokeLinecap="round" />
              <path d="M5 6V20C7.5 18.5 9.5 18.5 12 20V6" stroke="#1C1917" strokeWidth="1.6" />
              <path d="M12 6V20C14.5 18.5 16.5 18.5 19 20V6" stroke="#1C1917" strokeWidth="1.6" />
            </svg>
            <span className="font-serif-editorial text-xl sm:text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
              Al-Noor Atelier
            </span>
          </button>

          {/* Zone 2: 4 Concise Single-Line Nav Links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[var(--ink-secondary)]">
            <button
              type="button"
              onClick={() => navigate('/', 'packages')}
              className="hover:text-[var(--ink-primary)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Packages
            </button>
            <button
              type="button"
              onClick={() => navigate('/', 'collection')}
              className="hover:text-[var(--ink-primary)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Curtains
            </button>
            <button
              type="button"
              onClick={() => navigate('/', 'estimator')}
              className="hover:text-[var(--ink-primary)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Get Quote
            </button>
            <button
              type="button"
              onClick={() => navigate('/track/kilimani-8821')}
              className={`hover:text-[var(--ink-primary)] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activePage === 'track' ? 'text-[var(--ink-primary)] underline underline-offset-4' : ''
              }`}
            >
              Track Order
            </button>
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={onOpenTradeGate}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Trade B2B
            </button>
          </div>
        </div>
      </header>

      {/* Stakeholder Workspace Switcher Strip (Outside top bar contract for full role auditability) */}
      <div className="border-b border-[var(--border-hairline)] bg-[var(--bg-linen)] no-print">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2 flex items-center justify-between gap-4 overflow-x-auto">
          <span className="text-[11px] font-medium text-[var(--ink-muted)] whitespace-nowrap shrink-0">
            Eastleigh BBS Mall · Kilimani Showroom · Mombasa Dispatch
          </span>
          <div className="flex items-center gap-1.5 shrink-0" role="navigation" aria-label="Workspace Switcher">
            {[
              { label: 'Storefront', path: '/', active: activePage === 'home' },
              { label: 'Client Tracker', path: '/track/kilimani-8821', active: activePage === 'track' },
              { label: 'B2B Trade', path: '/wholesale', active: activePage === 'wholesale' },
              { label: 'Owner Cockpit', path: '/admin', active: activePage === 'admin' },
              { label: 'Salesman Desk', path: '/staff', active: activePage === 'staff' },
              { label: 'Fundi QR', path: '/fundi/TKT-101', active: activePage === 'fundi' },
            ].map((item) => (
              <button
                key={item.path}
                type="button"
                onClick={() => navigate(item.path)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  item.active
                    ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-stone-elevated)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Content */}
      <main className="flex-1">{children}</main>

      {/* Architectural Dark Footer */}
      <footer className="bg-[var(--bg-espresso-dark)] text-[var(--ink-on-dark)] border-t border-[var(--border-dark-subtle)] no-print">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-12 grid grid-cols-1 md:grid-cols-3 gap-8">
          <div>
            <p className="font-serif-editorial text-2xl font-semibold">Al-Noor Atelier & Textiles</p>
            <p className="mt-2 text-sm text-[var(--ink-on-dark-muted)] max-w-sm leading-relaxed">
              Turkish mill-direct drapery, laser home measurements, M-Pesa receipted deposits, and East African cargo wholesale.
            </p>
          </div>
          <div className="text-sm space-y-1.5 text-[var(--ink-on-dark-muted)]">
            <p className="font-medium text-[var(--ink-on-dark)]">Showrooms & Trade Desks</p>
            <p>BBS Mall, 2nd Floor · Eastleigh 1st Ave, Nairobi</p>
            <p>Kilimani Chaka Rd Swatch Studio</p>
            <p className="font-mono-code text-xs pt-1">Paybill 522533 · +254 722 884 100</p>
          </div>
          <div className="text-sm space-y-2">
            <p className="font-medium text-[var(--ink-on-dark)]">Direct Portals</p>
            <div className="flex flex-wrap gap-3 text-xs text-[var(--ink-on-dark-muted)]">
              <button type="button" onClick={() => navigate('/track/kilimani-8821')} className="hover:text-white cursor-pointer">
                Order #ORD-8821
              </button>
              <button type="button" onClick={() => navigate('/track/mombasa-8819')} className="hover:text-white cursor-pointer">
                Mombasa Waybill #ORD-8819
              </button>
              <button type="button" onClick={() => navigate('/wholesale')} className="hover:text-white cursor-pointer">
                B2B Trade Matrix
              </button>
              <button type="button" onClick={() => navigate('/admin')} className="hover:text-white cursor-pointer">
                Owner Cockpit
              </button>
              <button type="button" onClick={() => navigate('/terms')} className="hover:text-white cursor-pointer">
                Terms &amp; Privacy
              </button>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
