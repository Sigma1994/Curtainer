import React, { useState } from 'react';
import { Check, Copy, ExternalLink, Globe, Lock, ShieldCheck, Wrench } from 'lucide-react';
import type { ShopFeatureFlags } from '../../lib/db/types.ts';

interface AppPageEntry {
  path: string;
  openPath: string;
  aliases?: string;
  title: string;
  description: string;
  access: string;
  group: 'public' | 'team' | 'owner';
  flagKey?: keyof ShopFeatureFlags;
}

const APP_PAGES: AppPageEntry[] = [
  {
    path: '/',
    openPath: '/',
    title: 'Public Storefront',
    description: 'Hero showcase, packages, fabric collection, room estimator, and lookbook.',
    access: 'Public',
    group: 'public',
  },
  {
    path: '/wholesale',
    openPath: '/wholesale',
    title: 'B2B Wholesale Dealer Portal',
    description: 'Trade pricing tiers, dealer accounts, and bulk RFQ submissions.',
    access: 'Dealer Login / Public',
    group: 'public',
  },
  {
    path: '/track  &  /track/:token',
    openPath: '/track',
    title: 'Customer Order Tracker',
    description: 'Live order progress and remaining M-Pesa balance lookup.',
    access: 'Phone Last-4 Verified',
    group: 'public',
  },
  {
    path: '/terms',
    openPath: '/terms',
    aliases: '/privacy',
    title: 'Terms & Privacy',
    description: 'Policies, Paybill details, and customer privacy notice.',
    access: 'Public',
    group: 'public',
  },
  {
    path: '/staff',
    openPath: '/staff',
    title: 'Staff Sales & Service Desk',
    description: 'Generalist queue for REP & OWNER team members: quotes, floor locks, payment ledger, and external fundi handoffs.',
    access: 'REP / OWNER · Toggleable',
    group: 'team',
    flagKey: 'enableStaffDesk',
  },
  {
    path: '/admin',
    openPath: '/admin',
    title: 'Shop Owner Admin Panel',
    description: 'Orders, fabrics, prices, settings, team access, webhook & AI logs.',
    access: 'Owner Google Sign-In',
    group: 'owner',
  },
  {
    path: '/executive',
    openPath: '/executive',
    title: 'Executive Vault',
    description: 'Daily financial digest, WhatsApp schedules, and live executive queries.',
    access: 'Owner Google + Vault Password',
    group: 'owner',
  },
  {
    path: '/setup-guide',
    openPath: '/setup-guide',
    aliases: '/production-guide',
    title: 'Owner Production Setup Guide',
    description: 'Step-by-step live deployment checklist for Meta, M-Pesa, and Gemini.',
    access: 'Owner Google + Vault Password',
    group: 'owner',
  },
];

const GROUP_META: Array<{
  key: AppPageEntry['group'];
  heading: string;
  subtitle: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    key: 'public',
    heading: 'Customer-Facing Pages',
    subtitle: 'Storefront, wholesale portal, order tracking, and policies.',
    Icon: Globe,
  },
  {
    key: 'team',
    heading: 'Team & Workshop Pages',
    subtitle: 'Internal staff and fundi tools toggled in Optional Add-Ons above.',
    Icon: Wrench,
  },
  {
    key: 'owner',
    heading: 'Owner & Management Pages',
    subtitle: 'Protected admin cockpit, executive vault, and setup checklist.',
    Icon: ShieldCheck,
  },
];

interface AppPagesGuideProps {
  featureFlags?: Partial<ShopFeatureFlags>;
  onNavigate?: (to: string) => void;
  onNotify?: (msg: string, isError?: boolean) => void;
}

export function AppPagesGuide({ featureFlags, onNavigate, onNotify }: AppPagesGuideProps) {
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const handleCopy = async (openPath: string) => {
    const fullUrl =
      typeof window !== 'undefined' ? `${window.location.origin}${openPath}` : openPath;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedPath(openPath);
      onNotify?.(`Copied ${openPath}`);
      window.setTimeout(() => setCopiedPath((prev) => (prev === openPath ? null : prev)), 1800);
    } catch {
      onNotify?.(`Link: ${fullUrl}`);
    }
  };

  const handleOpen = (openPath: string) => {
    if (onNavigate) {
      onNavigate(openPath);
    } else if (typeof window !== 'undefined') {
      window.location.assign(openPath);
    }
  };

  return (
    <section
      aria-label="App Pages Directory"
      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 border-b border-[var(--border-hairline)] pb-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--ink-muted)]">
            Navigation Reference
          </p>
          <h3 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)] mt-0.5">
            All Pages in the App
          </h3>
          <p className="text-xs text-[var(--ink-muted)] mt-1">
            Quick directory of every customer, team, and owner route with live module status and one-tap links.
          </p>
        </div>
        <span className="font-mono-code text-[11px] text-[var(--ink-secondary)] shrink-0">
          {APP_PAGES.length} routes
        </span>
      </div>

      <div className="space-y-5">
        {GROUP_META.map(({ key, heading, subtitle, Icon }) => {
          const items = APP_PAGES.filter((p) => p.group === key);
          return (
            <div key={key} className="space-y-2.5">
              <div className="flex items-center gap-2">
                <Icon className="w-4 h-4 text-[var(--cta-emerald)] shrink-0" />
                <div>
                  <h4 className="text-sm font-semibold text-[var(--ink-primary)] leading-tight">
                    {heading}
                  </h4>
                  <p className="text-[11px] text-[var(--ink-muted)]">{subtitle}</p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {items.map((page) => {
                  const isToggleable = Boolean(page.flagKey);
                  const isEnabled = page.flagKey ? Boolean(featureFlags?.[page.flagKey]) : true;
                  const isCopied = copiedPath === page.openPath;

                  return (
                    <div
                      key={page.path}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-4 flex flex-col justify-between gap-3 transition-colors hover:border-[var(--border-strong)]"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[var(--ink-primary)] leading-snug">
                              {page.title}
                            </p>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                              <code className="font-mono-code text-[11px] font-medium text-[var(--cta-emerald)]">
                                {page.path}
                              </code>
                              {page.aliases && (
                                <span className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                                  alias: {page.aliases}
                                </span>
                              )}
                            </div>
                          </div>

                          {isToggleable ? (
                            <span
                              className={`text-[10px] font-semibold uppercase tracking-[0.06em] shrink-0 ${
                                isEnabled ? 'text-[var(--cta-emerald)]' : 'text-[var(--status-amber)]'
                              }`}
                            >
                              {isEnabled ? 'Enabled' : 'Off'}
                            </span>
                          ) : key === 'owner' ? (
                            <Lock className="w-3.5 h-3.5 text-[var(--ink-muted)] shrink-0 mt-0.5" />
                          ) : null}
                        </div>

                        <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">
                          {page.description}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--border-hairline)]">
                        <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                          {page.access}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCopy(page.openPath)}
                            className="min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold border border-[var(--border-hairline)] bg-[var(--bg-linen)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:border-[var(--border-strong)] inline-flex items-center gap-1 cursor-pointer transition-colors"
                          >
                            {isCopied ? (
                              <>
                                <Check className="w-3 h-3 text-[var(--cta-emerald)]" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                Copy
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpen(page.openPath)}
                            className="min-h-[32px] px-3 rounded-lg text-[11px] font-semibold bg-[var(--ink-primary)] text-[var(--bg-alabaster)] hover:opacity-90 inline-flex items-center gap-1 cursor-pointer transition-opacity"
                          >
                            Open
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
