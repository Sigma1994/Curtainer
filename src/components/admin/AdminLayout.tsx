import React from 'react';
import {
  BarChart3,
  ClipboardList,
  ExternalLink,
  LogOut,
  MessageSquareText,
  Package,
  Scissors,
  Settings,
  Shield,
  Store,
  Users,
} from 'lucide-react';
import type { ShopFeatureFlags } from '../../lib/db/types.ts';
import type { AdminTab } from '../../lib/router.ts';
import type { AdminCounts } from './adminConstants.ts';

interface AdminLayoutProps {
  shopName: string;
  activeTab: AdminTab;
  onSelectTab: (tab: AdminTab) => void;
  counts?: AdminCounts;
  featureFlags?: ShopFeatureFlags;
  onOpenQuickCommand: () => void;
  onNavigate: (to: string) => void;
  onSignOut?: () => void | Promise<void>;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{ id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'orders', label: 'Orders', icon: Package },
  { id: 'quotes', label: 'Quotes', icon: ClipboardList },
  { id: 'fabrics', label: 'Fabrics & Media', icon: Scissors },
  { id: 'insights', label: 'Insights', icon: BarChart3 },
  { id: 'settings', label: 'Settings & Team', icon: Settings },
];

export function AdminLayout({
  shopName,
  activeTab,
  onSelectTab,
  counts,
  featureFlags,
  onOpenQuickCommand,
  onNavigate,
  onSignOut,
  children,
}: AdminLayoutProps) {
  const badgeFor = (tab: AdminTab): number | null => {
    if (!counts) return null;
    if (tab === 'quotes' && counts.quotesNeedsReply > 0) return counts.quotesNeedsReply;
    if (tab === 'fabrics' && counts.lowStockCount > 0) return counts.lowStockCount;
    return null;
  };

  const optionalLinks = [
    featureFlags?.enableStaffDesk && { label: 'Staff Desk', to: '/staff', icon: Users },
    featureFlags?.enableExecutiveVault && { label: 'Executive Vault', to: '/executive', icon: Shield },
  ].filter(Boolean) as Array<{ label: string; to: string; icon: React.ComponentType<{ className?: string }> }>;

  return (
    <div className="min-h-screen bg-[var(--bg-alabaster)] flex flex-col">
      {/* Espresso Top Bar */}
      <header className="sticky top-0 z-30 bg-[var(--bg-espresso-dark)] text-[var(--ink-on-dark)] border-b border-[var(--border-dark-subtle)]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-serif-editorial text-xl sm:text-2xl font-semibold tracking-tight truncate">
              {shopName}
            </span>
            <span className="hidden sm:inline-block text-[11px] font-mono-code uppercase tracking-wider text-[var(--accent-brass)] border-l border-[var(--border-dark-subtle)] pl-3">
              Owner Workspace
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenQuickCommand}
              className="min-h-[44px] sm:min-h-[36px] px-3 sm:px-3.5 rounded-lg text-xs font-semibold bg-[var(--accent-brass)] text-[var(--bg-espresso-dark)] hover:bg-[#cfa86e] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <MessageSquareText className="w-4 h-4" />
              <span className="hidden sm:inline">Quick Command</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-xs font-medium border border-[var(--border-dark-subtle)] text-[var(--ink-on-dark)] hover:bg-[var(--bg-espresso-card)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Store className="w-4 h-4" />
              <span className="hidden md:inline">View Storefront</span>
            </button>

            {onSignOut && (
              <button
                type="button"
                onClick={onSignOut}
                aria-label="Sign out"
                className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-xs font-medium text-[var(--ink-on-dark-muted)] hover:text-[var(--ink-on-dark)] hover:bg-[var(--bg-espresso-card)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span className="hidden md:inline">Sign Out</span>
              </button>
            )}
          </div>
        </div>

        {/* Mobile Scrollable Tab Rail */}
        <nav
          aria-label="Admin sections"
          className="lg:hidden overflow-x-auto border-t border-[var(--border-dark-subtle)] px-3 py-2 flex items-center gap-2"
        >
          <div role="tablist" aria-label="Workspace tabs" className="flex items-center gap-2 min-w-max">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              const badge = badgeFor(id);
              return (
                <button
                  key={id}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  onClick={() => onSelectTab(id)}
                  className={`min-h-[44px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    active
                      ? 'bg-[var(--bg-alabaster)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-on-dark-muted)] hover:text-[var(--ink-on-dark)] hover:bg-[var(--bg-espresso-card)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                  {badge !== null && (
                    <span className="ml-0.5 px-1.5 py-0.5 rounded bg-[var(--accent-brass)] text-[var(--bg-espresso-dark)] text-[10px] font-bold">
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      </header>

      <div className="flex-1 max-w-[1440px] w-full mx-auto flex">
        {/* Desktop Espresso Sidebar */}
        <aside className="hidden lg:flex w-60 shrink-0 flex-col bg-[var(--bg-espresso-dark)] text-[var(--ink-on-dark)] border-r border-[var(--border-dark-subtle)] p-4 gap-6">
          <div role="tablist" aria-orientation="vertical" aria-label="Workspace tabs" className="space-y-1">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              const badge = badgeFor(id);
              return (
                <button
                  key={id}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  onClick={() => onSelectTab(id)}
                  className={`w-full min-h-[42px] px-3.5 rounded-lg text-sm font-medium flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    active
                      ? 'bg-[var(--bg-espresso-card)] text-[var(--accent-brass)] border border-[var(--border-brass-subtle)]'
                      : 'text-[var(--ink-on-dark-muted)] hover:text-[var(--ink-on-dark)] hover:bg-[var(--bg-espresso-card)]/60 border border-transparent'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    {label}
                  </span>
                  {badge !== null && (
                    <span className="px-1.5 py-0.5 rounded bg-[var(--accent-brass)] text-[var(--bg-espresso-dark)] text-[11px] font-bold tabular-nums">
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {optionalLinks.length > 0 && (
            <div className="pt-4 border-t border-[var(--border-dark-subtle)] space-y-1.5">
              <p className="px-3 text-[11px] font-mono-code uppercase tracking-wider text-[var(--ink-on-dark-muted)]">
                Enabled Add-Ons
              </p>
              {optionalLinks.map(({ label, to, icon: Icon }) => (
                <button
                  key={to}
                  type="button"
                  onClick={() => onNavigate(to)}
                  className="w-full min-h-[38px] px-3 rounded-lg text-xs font-medium text-[var(--ink-on-dark-muted)] hover:text-[var(--ink-on-dark)] hover:bg-[var(--bg-espresso-card)] flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Icon className="w-3.5 h-3.5" />
                    {label}
                  </span>
                  <ExternalLink className="w-3 h-3 opacity-70" />
                </button>
              ))}
            </div>
          )}
        </aside>

        {/* Main Panel */}
        <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 space-y-6">{children}</main>
      </div>
    </div>
  );
}
