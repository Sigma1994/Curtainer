import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Clock,
  Download,
  FileText,
  PauseCircle,
  PlayCircle,
  PowerOff,
  RefreshCw,
  Send,
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
} from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import type { ComprehensiveAnalyticsBundle, CoreAnalyticsReport } from '../../lib/reporting/analytics-engine.ts';
import { downloadDailyReportPdf } from '../../lib/reporting/daily-report-pdf.ts';

interface ComprehensiveReportsPanelProps {
  mode: 'admin' | 'executive';
  executiveToken?: string | null;
  onNotify: (msg: string, isError?: boolean) => void;
  defaultShowFullReport?: boolean;
}

function gradeClasses(score: number): { bar: string; text: string } {
  if (score >= 85) return { bar: 'bg-emerald-600', text: 'text-emerald-700' };
  if (score >= 65) return { bar: 'bg-amber-500', text: 'text-amber-700' };
  return { bar: 'bg-rose-600', text: 'text-rose-700' };
}

function QualityMeterRow({ quality }: { quality: CoreAnalyticsReport['quality'] }) {
  const items = [
    { key: 'CLARITY', m: quality.clarity },
    { key: 'PRECISION', m: quality.precision },
    { key: 'ACCURACY', m: quality.accuracy },
  ];
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
      {items.map(({ key, m }) => {
        const cls = gradeClasses(m.score);
        return (
          <div key={key} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3">
            <div className="flex items-center justify-between text-[11px] font-semibold">
              <span className="tracking-wider text-[var(--ink-muted)]">{key}</span>
              <span className={`tabular-nums ${cls.text}`}>{m.score}/100 · {m.grade}</span>
            </div>
            <div className="mt-1.5 h-2 w-full rounded-full bg-[var(--bg-stone-elevated)] overflow-hidden">
              <div className={`h-full rounded-full transition-all ${cls.bar}`} style={{ width: `${m.score}%` }} />
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-[var(--ink-secondary)]">{m.rationale}</p>
          </div>
        );
      })}
    </div>
  );
}

export function ComprehensiveReportsPanel({
  mode,
  executiveToken,
  onNotify,
  defaultShowFullReport = false,
}: ComprehensiveReportsPanelProps) {
  const [bundle, setBundle] = useState<ComprehensiveAnalyticsBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [showFullReport, setShowFullReport] = useState(defaultShowFullReport);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [customTime, setCustomTime] = useState('20:00');
  const [customPauseDays, setCustomPauseDays] = useState('2');
  const [lastFeedback, setLastFeedback] = useState<string | null>(null);

  const apiFetch = useCallback(
    async (path: string, init?: RequestInit) => {
      if (mode === 'executive' && executiveToken) {
        return fetch(path, {
          ...init,
          headers: {
            ...(init?.headers ?? {}),
            Authorization: `Bearer ${executiveToken}`,
            ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          },
        });
      }
      return authFetch(path, init);
    },
    [mode, executiveToken]
  );

  const loadBundle = useCallback(async () => {
    setLoading(true);
    try {
      const endpoint = mode === 'executive' ? '/api/executive/analytics-report' : '/api/admin/analytics-report';
      const res = await apiFetch(endpoint);
      if (!res.ok) throw new Error('Could not load analytics report.');
      const data = await res.json();
      setBundle(data.bundle);
      const cfg = data.bundle?.summary?.config;
      if (cfg) {
        setCustomTime(`${String(cfg.sendHourEat).padStart(2, '0')}:${String(cfg.sendMinuteEat).padStart(2, '0')}`);
      }
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setLoading(false);
    }
  }, [apiFetch, mode, onNotify]);

  useEffect(() => {
    void loadBundle();
  }, [loadBundle]);

  const patchSchedule = async (payload: Record<string, unknown>, label: string, feedback?: string) => {
    setBusyAction(label);
    setLastFeedback(null);
    try {
      const endpoint = mode === 'executive' ? '/api/executive/config' : '/api/admin/daily-summary/config';
      const res = await apiFetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not update schedule.');
      await loadBundle();
      if (feedback) setLastFeedback(feedback);
      onNotify(feedback || 'Daily report schedule updated.');
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendNow = async () => {
    setBusyAction('send');
    try {
      const endpoint = mode === 'executive' ? '/api/executive/send-now' : '/api/admin/daily-summary/send-now';
      const res = await apiFetch(endpoint, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not send test report.');
      await loadBundle();
      const failed = (json.deliveries ?? []).find((d: { ok: boolean }) => !d.ok);
      if (failed) {
        onNotify(`Broadcast logged, but Meta delivery failed: ${failed.error || 'check token / 24h window'}`, true);
      } else {
        onNotify('Daily text report summary dispatched to WhatsApp with interactive controls.');
      }
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadPdf = () => {
    if (!bundle) return;
    const filename = downloadDailyReportPdf(bundle);
    onNotify(`Downloaded on-demand colorful PDF: ${filename}`);
  };

  if (loading && !bundle) {
    return (
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 animate-pulse space-y-3">
        <div className="h-6 w-64 rounded bg-[var(--bg-stone-elevated)]" />
        <div className="h-24 w-full rounded bg-[var(--bg-stone-elevated)]" />
      </div>
    );
  }

  if (!bundle) return null;

  const cfg = bundle.summary.config;
  const hh = String(cfg.sendHourEat).padStart(2, '0');
  const mm = String(cfg.sendMinuteEat).padStart(2, '0');
  const h12 = cfg.sendHourEat % 12 === 0 ? 12 : cfg.sendHourEat % 12;
  const ampm = cfg.sendHourEat >= 12 ? 'PM' : 'AM';
  const timeLabel = `${h12}:${mm} ${ampm} EAT (${hh}:${mm})`;
  const isPausedTemp = Boolean(cfg.pausedUntilIso && new Date(cfg.pausedUntilIso).getTime() > Date.now());
  const isOffIndef = Boolean(cfg.pausedIndefinitely || !cfg.autoSendEnabled);

  const handleSaveCustomTime = () => {
    const [hStr, mStr] = customTime.split(':');
    const h = Number(hStr);
    const m = Number(mStr);
    if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(m) || m < 0 || m > 59) {
      onNotify('Pick a valid time between 00:00 and 23:59 EAT.', true);
      return;
    }
    void patchSchedule(
      { sendHourEat: h, sendMinuteEat: m, resume: true },
      'time',
      `Daily automated text broadcast rescheduled to ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} EAT.`
    );
  };

  const handleCustomPause = () => {
    const days = Number(customPauseDays);
    if (!Number.isFinite(days) || days < 1 || days > 365) {
      onNotify('Enter a pause duration between 1 and 365 days.', true);
      return;
    }
    void patchSchedule(
      { pauseDays: days },
      'pause_custom',
      `Daily report paused for ${days} day(s). Reply START, RESUME, or "turn daily ${h12}:${mm} ${ampm} reports back on" on WhatsApp to re-enable early.`
    );
  };

  return (
    <div className="space-y-5">
      {/* Header & Strict Delivery Mode Controls */}
      <section className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-linen)] p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-[var(--cta-emerald)]" />
              <h3 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                Comprehensive Reporting &amp; Analytics
              </h3>
            </div>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              Evaluated on <strong>CLARITY</strong>, <strong>PRECISION</strong>, and <strong>ACCURACY</strong> · Every report includes 3 main business &amp; operations recommendations.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowFullReport((v) => !v)}
              className="min-h-[40px] px-3.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              {showFullReport ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              {showFullReport ? 'Hide Full Report' : 'View Full Report (On-Demand)'}
            </button>
            <button
              type="button"
              onClick={handleDownloadPdf}
              className="min-h-[40px] px-3.5 rounded-lg text-xs font-semibold bg-[#14593E] text-white hover:bg-[#0f4631] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              Download Daily PDF (On-Demand)
            </button>
            <button
              type="button"
              onClick={() => void loadBundle()}
              aria-label="Refresh analytics report"
              className="min-h-[40px] px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* 3 Delivery Policy Badges + Automated Broadcast Diagnostics */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5 space-y-1">
            <p className="font-semibold text-[var(--ink-primary)] inline-flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-[var(--cta-emerald)]" />
              Daily Text Report Summary
            </p>
            <p className="text-[11px] font-medium text-[var(--cta-emerald)]">AUTOMATED · Scheduled {timeLabel}</p>
            <p className="text-[11px] text-[var(--ink-muted)]">
              Status:{' '}
              {isOffIndef
                ? 'Switched off indefinitely'
                : isPausedTemp
                  ? `Paused until ${new Date(cfg.pausedUntilIso!).toLocaleDateString('en-KE')}`
                  : 'Active (live Meta delivery)'}
            </p>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5 space-y-1">
            <p className="font-semibold text-[var(--ink-primary)] inline-flex items-center gap-1.5">
              <Download className="w-4 h-4 text-blue-700" />
              Daily PDF Report (Colorful Charts)
            </p>
            <p className="text-[11px] font-medium text-blue-700">ON-DEMAND ONLY · Manual trigger</p>
            <p className="text-[11px] text-[var(--ink-muted)]">Includes vector donut, bar, funnel charts &amp; 3 recommendations per report.</p>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5 space-y-1">
            <p className="font-semibold text-[var(--ink-primary)] inline-flex items-center gap-1.5">
              <FileText className="w-4 h-4 text-purple-700" />
              Full Multi-Report View
            </p>
            <p className="text-[11px] font-medium text-purple-700">ON-DEMAND ONLY · Never automated</p>
            <p className="text-[11px] text-[var(--ink-muted)]">5 operational &amp; business reports scored on Clarity, Precision &amp; Accuracy.</p>
          </div>
        </div>

        {/* Last Delivery Diagnostic Strip */}
        {(cfg.lastDeliveryAttemptAt || cfg.lastDeliveryStatus) && (
          <div
            className={`rounded-lg px-3.5 py-2.5 text-xs flex flex-wrap items-center gap-2 border ${
              cfg.lastDeliveryStatus === 'failed'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            {cfg.lastDeliveryStatus === 'failed' ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            )}
            <span>
              Last broadcast attempt:{' '}
              <strong className="font-mono-code">
                {cfg.lastDeliveryAttemptAt ? new Date(cfg.lastDeliveryAttemptAt).toLocaleString('en-KE') : '—'}
              </strong>{' '}
              · Result: <strong>{cfg.lastDeliveryStatus ?? 'pending'}</strong>
              {cfg.lastAutoSentDateEat ? ` · Last sent EAT date: ${cfg.lastAutoSentDateEat}` : ''}
              {cfg.lastDeliveryError ? ` · Error: ${cfg.lastDeliveryError}` : ''}
            </span>
          </div>
        )}

        {/* Automated Daily Text Broadcast Controls (Change Time / Pause / Turn Off / Resume) */}
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-[var(--ink-primary)]">
              Automated Daily Text Controls (mirrored in WhatsApp buttons)
            </p>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleSendNow}
              className="min-h-[34px] px-3 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <Send className="w-3.5 h-3.5" />
              {busyAction === 'send' ? 'Sending...' : 'Send Daily Text Now'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex items-center gap-1.5">
              <span className="text-[var(--ink-muted)]">Time (EAT):</span>
              <input
                type="time"
                value={customTime}
                onChange={(e) => setCustomTime(e.target.value)}
                className="px-2 py-1 rounded border border-[var(--border-strong)] bg-white font-mono-code text-xs"
              />
            </label>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleSaveCustomTime}
              className="min-h-[32px] px-3 rounded border border-[var(--border-strong)] bg-white hover:bg-[var(--bg-stone-elevated)] font-medium cursor-pointer disabled:opacity-60"
            >
              Save Time
            </button>

            <span className="text-[var(--border-strong)]">|</span>

            {[1, 3, 7].map((d) => (
              <button
                key={d}
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void patchSchedule(
                    { pauseDays: d },
                    `pause_${d}`,
                    `Daily report paused for ${d} day${d === 1 ? '' : 's'}. Reply START, RESUME, or "turn daily ${h12}:${mm} ${ampm} reports back on" on WhatsApp to re-enable.`
                  )
                }
                className="min-h-[32px] px-2.5 rounded border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1 font-medium cursor-pointer disabled:opacity-60"
              >
                <PauseCircle className="w-3.5 h-3.5" />
                Pause {d === 7 ? '1 wk' : `${d}d`}
              </button>
            ))}

            <div className="inline-flex items-center gap-1">
              <input
                type="number"
                min={1}
                max={365}
                value={customPauseDays}
                onChange={(e) => setCustomPauseDays(e.target.value)}
                aria-label="Custom pause days"
                className="w-14 px-2 py-1 rounded border border-[var(--border-strong)] bg-white font-mono-code text-xs"
              />
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleCustomPause}
                className="min-h-[32px] px-2.5 rounded border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 font-medium cursor-pointer disabled:opacity-60"
              >
                Pause Days
              </button>
            </div>

            {isPausedTemp || isOffIndef ? (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void patchSchedule({ resume: true }, 'resume', `Daily automated report re-enabled for ${timeLabel}.`)
                }
                className="min-h-[32px] px-3 rounded bg-emerald-700 text-white hover:bg-emerald-800 inline-flex items-center gap-1 font-semibold cursor-pointer disabled:opacity-60"
              >
                <PlayCircle className="w-3.5 h-3.5" />
                Resume Daily Report
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void patchSchedule(
                    { pausedIndefinitely: true },
                    'off',
                    `Daily report switched off indefinitely. Reply START, RESUME, or "turn daily ${h12}:${mm} ${ampm} reports back on" on WhatsApp to re-enable.`
                  )
                }
                className="min-h-[32px] px-2.5 rounded border border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100 inline-flex items-center gap-1 font-medium cursor-pointer disabled:opacity-60"
              >
                <PowerOff className="w-3.5 h-3.5" />
                Turn Off
              </button>
            )}
          </div>

          {lastFeedback && (
            <p className="text-[11px] font-medium text-[var(--ink-primary)] bg-white border border-[var(--border-hairline)] rounded px-3 py-2">
              {lastFeedback}
            </p>
          )}
        </div>

        {/* Overall Quality Evaluation */}
        <div className="space-y-2">
          <p className="text-xs font-semibold text-[var(--ink-primary)]">
            Overall Quality Score: <span className="tabular-nums">{bundle.overallQuality.overallScore}/100</span>
          </p>
          <QualityMeterRow quality={bundle.overallQuality} />
        </div>

        {/* Overall 3 Main Recommendations */}
        <div className="rounded-lg border border-amber-300/70 bg-amber-50/60 p-4 space-y-2.5">
          <h4 className="text-sm font-semibold text-[var(--ink-primary)]">
            3 Main Recommendations (Priority Actions)
          </h4>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {bundle.overallRecommendations.map((rec) => (
              <div key={rec.rank} className="rounded-lg border border-amber-200 bg-white p-3 space-y-1">
                <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide">
                  <span className="text-amber-800">#{rec.rank} · {rec.area}</span>
                  <span className={rec.priority === 'high' ? 'text-rose-700' : rec.priority === 'medium' ? 'text-amber-700' : 'text-emerald-700'}>
                    {rec.priority}
                  </span>
                </div>
                <p className="text-xs font-semibold text-[var(--ink-primary)]">{rec.title}</p>
                <p className="text-[11px] text-[var(--ink-secondary)] leading-snug">{rec.actionStep}</p>
                <p className="text-[10px] text-emerald-700 font-medium pt-0.5">{rec.expectedImpact}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ON-DEMAND FULL MULTI-REPORT VIEW */}
      {showFullReport && (
        <div className="space-y-5">
          {bundle.reports.map((rep) => {
            const maxVal = Math.max(
              1,
              ...rep.chartData.map((d) => Math.max(d.value, d.secondaryValue ?? 0))
            );
            return (
              <article
                key={rep.id}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] overflow-hidden"
              >
                <div className="px-5 py-3.5 text-white flex flex-wrap items-center justify-between gap-2" style={{ backgroundColor: rep.accentColor }}>
                  <div>
                    <h4 className="font-serif-editorial text-xl font-semibold">{rep.title}</h4>
                    <p className="text-[11px] text-white/85">{rep.subtitle}</p>
                  </div>
                  <span className="text-xs font-semibold bg-white/20 px-2.5 py-1 rounded-full tabular-nums">
                    Quality {rep.quality.overallScore}/100
                  </span>
                </div>

                <div className="p-5 space-y-4">
                  <QualityMeterRow quality={rep.quality} />

                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    {rep.kpis.map((k) => (
                      <div key={k.label} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3">
                        <p className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold">{k.label}</p>
                        <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--ink-primary)]">{k.value}</p>
                        <p className="text-[11px] text-[var(--ink-secondary)]">{k.sublabel}</p>
                      </div>
                    ))}
                  </div>

                  {/* Visual Chart */}
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-white p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[var(--ink-primary)]">{rep.chartTitle}</p>
                      {rep.chartSecondaryLabel && (
                        <p className="text-[11px] text-[var(--ink-muted)]">
                          Primary: {rep.chartPrimaryLabel} · Secondary bar: {rep.chartSecondaryLabel}
                        </p>
                      )}
                    </div>
                    <div className="space-y-2">
                      {rep.chartData.map((row) => (
                        <div key={row.label} className="grid grid-cols-12 items-center gap-2 text-xs">
                          <span className="col-span-3 sm:col-span-2 font-medium text-[var(--ink-primary)] truncate">{row.label}</span>
                          <div className="col-span-6 sm:col-span-7 space-y-1">
                            <div className="h-3 w-full rounded bg-[var(--bg-stone-elevated)] overflow-hidden">
                              <div
                                className="h-full rounded transition-all"
                                style={{
                                  width: `${row.value > 0 ? Math.max(3, (row.value / maxVal) * 100) : 0}%`,
                                  backgroundColor: row.color,
                                }}
                              />
                            </div>
                            {row.secondaryValue !== undefined && (
                              <div className="h-2 w-full rounded bg-[var(--bg-alabaster)] overflow-hidden">
                                <div
                                  className="h-full rounded bg-[#B8925A]"
                                  style={{
                                    width: `${row.secondaryValue > 0 ? Math.max(2, (row.secondaryValue / maxVal) * 100) : 0}%`,
                                  }}
                                />
                              </div>
                            )}
                          </div>
                          <span className="col-span-3 text-right font-mono-code text-[11px] text-[var(--ink-secondary)] tabular-nums">
                            {row.formattedValue}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* 3 Main Recommendations for this Report */}
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-[var(--ink-primary)]">
                      3 Main Recommendations — {rep.title}
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {rep.recommendations.map((rec) => (
                        <div key={rec.rank} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5 space-y-1">
                          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide">
                            <span className="text-[var(--ink-muted)]">#{rec.rank} · {rec.area}</span>
                            <span className={rec.priority === 'high' ? 'text-rose-700' : rec.priority === 'medium' ? 'text-amber-700' : 'text-emerald-700'}>
                              {rec.priority}
                            </span>
                          </div>
                          <p className="text-xs font-semibold text-[var(--ink-primary)]">{rec.title}</p>
                          <p className="text-[11px] text-[var(--ink-secondary)] leading-snug">{rec.actionStep}</p>
                          <p className="text-[10px] text-emerald-700 font-medium pt-0.5">{rec.expectedImpact}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
