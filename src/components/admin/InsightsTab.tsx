import React, { useState } from 'react';
import { AlertTriangle, Download } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import { formatKes } from '../../lib/router.ts';
import type { AdminInsightsData } from '../../hooks/useAdminData.ts';
import { ComprehensiveReportsPanel } from './ComprehensiveReportsPanel.tsx';

interface InsightsTabProps {
  insights: AdminInsightsData | null;
  loading: boolean;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function InsightsTab({ insights, loading, onNotify }: InsightsTabProps) {
  const [downloading, setDownloading] = useState(false);

  const handleDownloadBackup = async () => {
    setDownloading(true);
    try {
      const res = await authFetch('/api/admin/backup-export');
      if (!res.ok) throw new Error('Backup export failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `al-noor-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify('Backup JSON downloaded.');
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setDownloading(false);
    }
  };

  if (loading && !insights) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-32 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
        <div className="h-48 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
      </div>
    );
  }

  return (
    <div role="tabpanel" aria-label="Insights and Receipts" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">Insights &amp; Receipts</h2>
          <p className="text-xs text-[var(--ink-muted)]">Channel attribution, M-Pesa ledger, stock alerts, comprehensive reports, and shop backup.</p>
        </div>
        <button
          type="button"
          disabled={downloading}
          onClick={handleDownloadBackup}
          className="min-h-[44px] sm:min-h-[38px] px-4 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-linen)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          <Download className="w-4 h-4" />
          {downloading ? 'Preparing...' : 'Backup JSON'}
        </button>
      </div>

      {/* Comprehensive Reporting, On-Demand PDF/Full Report & Automated 8:00 PM Controls */}
      <ComprehensiveReportsPanel mode="admin" onNotify={onNotify} />

      {/* Marketing Attribution */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
          <h3 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">Lead Source Attribution</h3>
          <p className="text-[11px] text-[var(--ink-muted)]">Actual M-Pesa collected vs. agreed order book</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {(insights?.attribution ?? []).map((row) => (
            <div key={row.channel} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5">
              <p className="text-xs font-mono-code uppercase text-[var(--ink-muted)]">{row.label || row.channel}</p>
              <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--ink-primary)]">
                {formatKes(row.actualMpesaCollectedKes ?? 0)}
              </p>
              <p className="text-[11px] text-[var(--ink-secondary)] tabular-nums">
                Order book: {formatKes(row.verifiedRevenueKes ?? 0)}
              </p>
              <p className="mt-0.5 text-[11px] text-[var(--ink-muted)] tabular-nums">
                {row.leadsCount ?? 0} quote{row.leadsCount === 1 ? '' : 's'} · {row.paidOrders ?? 0} paid · {row.visitsBooked ?? 0} booked
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Cash Drawer vs. M-Pesa & External Fundi Payouts */}
      {insights?.paymentLedgerSummary && (
        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
            <h3 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">
              Cash Drawer vs. M-Pesa &amp; Fundi Payouts
            </h3>
            <p className="text-[11px] text-[var(--ink-muted)]">
              Collected ledger minus external fundi sewing costs
            </p>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5">
              <p className="text-[11px] font-medium text-[var(--ink-muted)]">M-Pesa Logged</p>
              <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--cta-emerald)]">
                {formatKes(insights.paymentLedgerSummary.mpesaCollectedKes)}
              </p>
              <p className="text-[10px] text-[var(--ink-muted)]">Verified STK &amp; Paybill entries</p>
            </div>
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5">
              <p className="text-[11px] font-medium text-[var(--ink-muted)]">Cash Drawer</p>
              <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--ink-primary)]">
                {formatKes(insights.paymentLedgerSummary.cashDrawerCollectedKes)}
              </p>
              <p className="text-[10px] text-[var(--ink-muted)]">Counter cash receipts logged</p>
            </div>
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5">
              <p className="text-[11px] font-medium text-[var(--ink-muted)]">External Fundi Cost</p>
              <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--status-amber)]">
                {formatKes(insights.paymentLedgerSummary.externalFundiCostTotalKes)}
              </p>
              <p className="text-[10px] text-[var(--ink-muted)] tabular-nums">
                Pending: {formatKes(insights.paymentLedgerSummary.externalFundiPendingKes)}
              </p>
            </div>
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5">
              <p className="text-[11px] font-medium text-[var(--ink-muted)]">Net After Fundi</p>
              <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--ink-primary)]">
                {formatKes(insights.paymentLedgerSummary.netAfterFundiPayoutsKes)}
              </p>
              <p className="text-[10px] text-[var(--ink-muted)]">Ledger collected minus sewing</p>
            </div>
          </div>

          <p className="text-[11px] text-[var(--ink-secondary)] tabular-nums">
            Payout split — M-Pesa: {formatKes(insights.paymentLedgerSummary.externalFundiPaidMpesaKes)} · Cash Drawer:{' '}
            {formatKes(insights.paymentLedgerSummary.externalFundiPaidCashKes)} · RTGS/Bank in:{' '}
            {formatKes(insights.paymentLedgerSummary.rtgsCollectedKes)}
          </p>
        </section>
      )}

      {/* Team Attribution (Thread Owner vs. Closer) */}
      {(insights?.repAttribution?.length ?? 0) > 0 && (
        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
            <h3 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">
              Team Attribution
            </h3>
            <p className="text-[11px] text-[var(--ink-muted)]">
              Splits thread ownership from who collected and closed
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-hairline)] text-[var(--ink-muted)]">
                <tr>
                  <th className="py-2 pr-3 font-medium">Team Member</th>
                  <th className="py-2 pr-3 font-medium text-right">Quotes Owned</th>
                  <th className="py-2 pr-3 font-medium text-right">Orders Owned</th>
                  <th className="py-2 pr-3 font-medium text-right">Orders Closed</th>
                  <th className="py-2 text-right font-medium">Collected on Closed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {insights!.repAttribution!.map((row) => (
                  <tr key={row.repName}>
                    <td className="py-2.5 pr-3 font-medium text-[var(--ink-primary)]">{row.repName}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums text-[var(--ink-secondary)]">{row.leadsOwned}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums text-[var(--ink-secondary)]">{row.ordersOwned}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums font-medium text-[var(--ink-primary)]">{row.ordersClosed}</td>
                    <td className="py-2.5 text-right tabular-nums font-semibold text-[var(--cta-emerald)]">
                      {formatKes(row.collectedClosedKes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Low Stock Alerts */}
      {(insights?.lowStockAlerts?.length ?? 0) > 0 && (
        <section className="rounded-xl border border-[var(--status-crimson)]/40 bg-[var(--status-crimson-bg)]/50 p-5 space-y-2.5">
          <h3 className="font-serif-editorial text-xl font-semibold text-[var(--status-crimson)] inline-flex items-center gap-2">
            <AlertTriangle className="w-5 h-5" />
            Low Stock Alerts
          </h3>
          <ul className="divide-y divide-[var(--status-crimson)]/20 text-sm">
            {insights!.lowStockAlerts.map((alert) => (
              <li key={alert.id} className="py-2 flex items-center justify-between gap-3">
                <span className="font-mono-code font-semibold text-[var(--ink-primary)]">
                  {alert.fabricSku} ({alert.rollCode})
                </span>
                <span className="tabular-nums text-[var(--status-crimson)] font-semibold">
                  {alert.remainingMeters.toFixed(1)}m left
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* M-Pesa Receipt Ledger */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-3">
        <h3 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">M-Pesa Receipt Ledger</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-hairline)] text-[var(--ink-muted)]">
              <tr>
                <th className="py-2 pr-3 font-medium">Receipt</th>
                <th className="py-2 pr-3 font-medium">Phone</th>
                <th className="py-2 pr-3 font-medium">Purpose</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {(insights?.mpesaTransactions ?? []).slice(0, 30).map((tx) => (
                <tr key={tx.id}>
                  <td className="py-2.5 pr-3 font-mono-code font-semibold text-[var(--ink-primary)]">
                    {tx.mpesaReceipt || tx.id.slice(0, 8)}
                  </td>
                  <td className="py-2.5 pr-3 font-mono-code text-[var(--ink-secondary)]">+{tx.phone.replace(/\D/g, '')}</td>
                  <td className="py-2.5 pr-3 text-[var(--ink-secondary)]">{tx.purpose.replace(/_/g, ' ')}</td>
                  <td className="py-2.5 pr-3">
                    <span
                      className={`font-semibold ${
                        tx.status === 'completed'
                          ? 'text-[var(--cta-emerald)]'
                          : tx.status === 'failed'
                          ? 'text-[var(--status-crimson)]'
                          : 'text-[var(--status-amber)]'
                      }`}
                    >
                      {tx.status}
                    </span>
                  </td>
                  <td className="py-2.5 text-right font-semibold tabular-nums text-[var(--ink-primary)]">
                    {formatKes(tx.amountKes)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
