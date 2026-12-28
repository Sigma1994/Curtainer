import React from 'react';
import { formatKes } from '../../lib/router.ts';
import type { AdminKpis } from './adminConstants.ts';

interface AdminKpiStripProps {
  kpis?: AdminKpis;
  loading?: boolean;
}

export function AdminKpiStrip({ kpis, loading }: AdminKpiStripProps) {
  if (loading && !kpis) {
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4" aria-busy="true">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-24 rounded-xl bg-[var(--bg-linen)] border border-[var(--border-hairline)] animate-pulse" />
        ))}
      </div>
    );
  }

  const ordersWithBalance = kpis?.ordersWithBalanceCount ?? 0;
  const readyCount = kpis?.readyToCollectCount ?? 0;
  const openQuotesCount = kpis?.openQuotesCount ?? 0;

  return (
    <section aria-label="Shop summary metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4">
        <p className="text-xs font-medium text-[var(--ink-muted)]">Paid Today (EAT)</p>
        <p className="mt-1.5 font-serif-editorial text-2xl sm:text-3xl font-semibold tabular-nums text-[var(--cta-emerald)]">
          {formatKes(kpis?.paidTodayEatKes ?? 0)}
        </p>
        <p className="mt-1 text-[11px] font-mono-code text-[var(--ink-muted)] tabular-nums">
          This month{kpis?.displayMonth ? ` (${kpis.displayMonth})` : ''}: {formatKes(kpis?.paidThisMonthEatKes ?? 0)}
        </p>
        <p className="mt-0.5 text-[10px] text-[var(--ink-muted)]">Verified receipts logged today</p>
      </div>

      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4">
        <p className="text-xs font-medium text-[var(--ink-muted)]">Owed on Active Orders</p>
        <p className="mt-1.5 font-serif-editorial text-2xl sm:text-3xl font-semibold tabular-nums text-[var(--ink-primary)]">
          {formatKes(kpis?.outstandingBalancesKes ?? 0)}
        </p>
        <p className="mt-1 text-[11px] text-[var(--ink-muted)] tabular-nums">
          {ordersWithBalance} active order{ordersWithBalance === 1 ? '' : 's'}
          {readyCount > 0 ? ` · ${formatKes(kpis?.readyToCollectKes ?? 0)} ready` : ''}
        </p>
        <p className="mt-0.5 text-[10px] text-[var(--ink-muted)]">Agreed total minus recorded paid</p>
      </div>

      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4">
        <p className="text-xs font-medium text-[var(--ink-muted)]">Quotes Needing Reply</p>
        <p
          className={`mt-1.5 font-serif-editorial text-2xl sm:text-3xl font-semibold tabular-nums ${
            (kpis?.unansweredCount ?? 0) > 0 ? 'text-[var(--status-amber)]' : 'text-[var(--ink-primary)]'
          }`}
        >
          {kpis?.unansweredCount ?? 0}
        </p>
        <p className="mt-1 text-[11px] text-[var(--ink-muted)] tabular-nums">
          Open quote est.: {formatKes(kpis?.openPipelineKes ?? 0)} ({openQuotesCount})
        </p>
        <p className="mt-0.5 text-[10px] text-[var(--ink-muted)]">Excludes converted &amp; lost quotes</p>
      </div>

      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4">
        <p className="text-xs font-medium text-[var(--ink-muted)]">Low Stock Items</p>
        <p
          className={`mt-1.5 font-serif-editorial text-2xl sm:text-3xl font-semibold tabular-nums ${
            (kpis?.lowStockCount ?? 0) > 0 ? 'text-[var(--status-crimson)]' : 'text-[var(--ink-primary)]'
          }`}
        >
          {kpis?.lowStockCount ?? 0}
        </p>
        <p className="mt-1 text-[11px] text-[var(--ink-muted)]">SKU total/lot &lt;6m or flagged</p>
        <p className="mt-0.5 text-[10px] text-[var(--ink-muted)]">Short end-rolls excluded when SKU in stock</p>
      </div>
    </section>
  );
}
