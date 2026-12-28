import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Lock,
  LogOut,
  Printer,
  RefreshCw,
  Send,
  Settings2,
  X,
} from 'lucide-react';
import type { ExecutiveDailySummary } from '../../lib/daily-summary.ts';
import type { DailySummaryConfig, DailySummaryDispatchRecord, DailySummarySectionKey } from '../../lib/db/types.ts';
import type { ExecutiveInquiryResult } from '../../lib/ai/executive-inquiry.ts';
import { formatKes } from '../../lib/router.ts';
import { DealersManagerTab } from './DealersManagerTab.tsx';
import { ComprehensiveReportsPanel } from '../admin/ComprehensiveReportsPanel.tsx';

interface ExecutiveVaultPageProps {
  onExitHome: () => void;
}

type VaultTab = 'overview' | 'fullreport' | 'marketing' | 'operations' | 'dealers' | 'whatsapp' | 'inquiry';

const SECTION_OPTIONS: Array<{ key: DailySummarySectionKey; label: string; description: string }> = [
  { key: 'revenue', label: 'Revenue & M-Pesa', description: 'Paybill receipts, purpose split, open balances' },
  { key: 'pipeline', label: 'Quote Pipeline', description: 'Open quotes, conversion funnel, estate demand' },
  { key: 'staffSla', label: 'Team & SLA Accountability', description: 'Salesman claim rates and overdue lead codes' },
  { key: 'marketing', label: 'Marketing Attribution', description: 'Completed M-Pesa vs order book per channel' },
  { key: 'ordersLogistics', label: 'Orders & Dispatch', description: 'Production stages and pending bus waybills' },
  { key: 'fundiFloor', label: 'Tailoring Floor', description: 'Job ticket completion rate and active queue' },
  { key: 'inventory', label: 'Fabric & Roll Inventory', description: 'Unreserved meters, drafts, and low-stock risk' },
  { key: 'recommendations', label: 'Action Priorities', description: 'Data-backed follow-ups ranked by urgency' },
];

const SUGGESTED_PROMPTS = [
  'Who is underperforming today and why?',
  'Which marketing channel brings the most actual M-Pesa?',
  'List all unpaid balances and open orders',
  'Which rolls need urgent reorder?',
  'What is the status of #ORD-8821?',
  'Draft tomorrow morning priorities',
];

export function ExecutiveVaultPage({ onExitHome }: ExecutiveVaultPageProps) {
  const [authStatus, setAuthStatus] = useState<'loading' | 'needs_setup' | 'env_passcode' | 'claimed_password'>('loading');
  // Session bearer token held strictly in React memory (never persisted to web storage)
  const [token, setToken] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [summary, setSummary] = useState<ExecutiveDailySummary | null>(null);
  const [history, setHistory] = useState<DailySummaryDispatchRecord[]>([]);
  const [authMode, setAuthMode] = useState<'env_passcode' | 'claimed_password' | 'needs_setup'>('needs_setup');
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<VaultTab>('overview');
  const [customizerOpen, setCustomizerOpen] = useState(false);
  const [draftConfig, setDraftConfig] = useState<DailySummaryConfig | null>(null);
  const [recipientText, setRecipientText] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [configNotice, setConfigNotice] = useState<string | null>(null);

  const [sendingWa, setSendingWa] = useState(false);
  const [waNotice, setWaNotice] = useState<string | null>(null);
  const [copiedWa, setCopiedWa] = useState(false);

  const [orderSearch, setOrderSearch] = useState('');
  const [orderStageFilter, setOrderStageFilter] = useState<string>('all');

  const [inquiryInput, setInquiryInput] = useState('');
  const [inquiryLoading, setInquiryLoading] = useState(false);
  const [inquiryThread, setInquiryThread] = useState<ExecutiveInquiryResult[]>([]);
  const [inquiryError, setInquiryError] = useState<string | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  // Change password state (only available for claimed_password mode)
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [pwNotice, setPwNotice] = useState<string | null>(null);
  const [pwError, setPwError] = useState<string | null>(null);

  const checkAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/executive/status');
      const d = await res.json();
      setAuthStatus(d.mode ?? 'needs_setup');
    } catch {
      setAuthStatus('needs_setup');
      setAuthError('Could not connect to executive service.');
    }
  }, []);

  useEffect(() => {
    checkAuthStatus();
  }, [checkAuthStatus]);

  const fetchSummary = useCallback(async (bearerToken: string) => {
    setLoadingData(true);
    setDataError(null);
    try {
      const res = await fetch('/api/executive/summary', {
        headers: { Authorization: `Bearer ${bearerToken}` },
      });
      if (res.status === 401) {
        setToken(null);
        setSummary(null);
        setAuthError('Your session expired. Sign in again.');
        return;
      }
      const d = await res.json();
      if (!res.ok) {
        setDataError(d.error || 'Could not load daily summary.');
        return;
      }
      setSummary(d.summary);
      setHistory(d.history ?? []);
      setAuthMode(d.authMode ?? 'claimed_password');
      setDraftConfig(d.summary.config);
      setRecipientText((d.summary.config.recipientPhones ?? []).join(', '));
    } catch {
      setDataError('Network error while loading summary.');
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    if (token) {
      fetchSummary(token);
    }
  }, [token, fetchSummary]);

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (passwordInput.trim().length < 8) {
      setAuthError('Use at least 8 characters for the admin password.');
      return;
    }
    if (passwordInput !== confirmPasswordInput) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await fetch('/api/executive/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      const d = await res.json();
      if (!res.ok) {
        setAuthError(d.error || 'Could not complete setup.');
        return;
      }
      setPasswordInput('');
      setConfirmPasswordInput('');
      setAuthStatus('claimed_password');
      setToken(d.token);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await fetch('/api/executive/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      const d = await res.json();
      if (!res.ok) {
        setAuthError(d.error || 'Sign in failed.');
        return;
      }
      setPasswordInput('');
      setToken(d.token);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = () => {
    setToken(null);
    setSummary(null);
    setHistory([]);
    setInquiryThread([]);
    setPasswordInput('');
    setCustomizerOpen(false);
    checkAuthStatus();
  };

  const handleSaveConfig = async () => {
    if (!token || !draftConfig) return;
    setSavingConfig(true);
    setConfigNotice(null);
    try {
      const recipientPhones = recipientText
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const res = await fetch('/api/executive/config', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          autoSendEnabled: draftConfig.autoSendEnabled,
          sendHourEat: draftConfig.sendHourEat,
          sendMinuteEat: draftConfig.sendMinuteEat,
          lowStockThresholdMeters: draftConfig.lowStockThresholdMeters,
          slaThresholdMinutes: draftConfig.slaThresholdMinutes,
          recipientPhones,
          includedSections: draftConfig.includedSections,
        }),
      });
      const d = await res.json();
      if (!res.ok) {
        setConfigNotice(d.error || 'Could not save preferences.');
        return;
      }
      setSummary(d.summary);
      setHistory(d.history ?? []);
      setDraftConfig(d.summary.config);
      setRecipientText(d.summary.config.recipientPhones.join(', '));
      setConfigNotice('Preferences saved. Live summary and WhatsApp schedule updated.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSendWhatsAppNow = async () => {
    if (!token) return;
    setSendingWa(true);
    setWaNotice(null);
    try {
      const res = await fetch('/api/executive/send-now', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });
      const d = await res.json();
      if (!res.ok) {
        setWaNotice(d.error || 'Failed to dispatch summary.');
        return;
      }
      setHistory(d.history ?? []);
      setSummary(d.summary);
      setWaNotice(`Dispatched to ${d.record.recipients.join(', ')} at ${new Date(d.record.sentAt).toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' })}.`);
    } finally {
      setSendingWa(false);
    }
  };

  const handleCopyWhatsApp = async () => {
    if (!summary) return;
    try {
      await navigator.clipboard.writeText(summary.whatsappFormattedText);
      setCopiedWa(true);
      setTimeout(() => setCopiedWa(false), 1800);
    } catch {
      // clipboard blocked
    }
  };

  const submitInquiry = async (promptText?: string) => {
    const q = (promptText ?? inquiryInput).trim();
    if (!token || !q) return;
    setInquiryLoading(true);
    setInquiryError(null);
    setInquiryInput('');
    setActiveTab('inquiry');
    try {
      const res = await fetch('/api/executive/inquiry', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ question: q }),
      });
      const d = await res.json();
      if (res.status === 401) {
        setToken(null);
        return;
      }
      if (!res.ok) {
        setInquiryError(d.error || 'Could not process inquiry.');
        return;
      }
      setInquiryThread((prev) => [...prev, d]);
      setTimeout(() => threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 80);
    } catch {
      setInquiryError('Network error sending inquiry.');
    } finally {
      setInquiryLoading(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setPwError(null);
    setPwNotice(null);
    const res = await fetch('/api/executive/change-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ currentPassword: currentPw, newPassword: newPw }),
    });
    const d = await res.json();
    if (!res.ok) {
      setPwError(d.error || 'Could not update password.');
      return;
    }
    setCurrentPw('');
    setNewPw('');
    setPwNotice('Admin password updated.');
  };

  const filteredOrders = useMemo(() => {
    if (!summary) return [];
    const term = orderSearch.trim().toLowerCase();
    return summary.ordersLogistics.orders.filter((o) => {
      if (orderStageFilter !== 'all' && o.status !== orderStageFilter) return false;
      if (!term) return true;
      return (
        o.orderCode.toLowerCase().includes(term) ||
        o.customerName.toLowerCase().includes(term) ||
        o.estateOrTown.toLowerCase().includes(term) ||
        (o.waybillCode?.toLowerCase().includes(term) ?? false)
      );
    });
  }, [summary, orderSearch, orderStageFilter]);

  // --- LOCKED / FIRST-RUN SETUP VIEW ---
  if (!token) {
    const isSetup = authStatus === 'needs_setup';
    return (
      <div className="min-h-[calc(100vh-140px)] flex items-center justify-center px-4 py-16 bg-[var(--bg-alabaster)]">
        <div className="w-full max-w-md border border-[var(--border-strong)] bg-[var(--bg-linen)] p-8 sm:p-10 rounded-xl">
          <div className="flex items-center gap-2 text-xs text-[var(--ink-muted)] mb-3">
            <Lock className="w-3.5 h-3.5 text-[var(--accent-brass-hover)]" />
            <span>Private Owner Portal</span>
            <span aria-hidden="true">·</span>
            <span>Restricted Access</span>
          </div>

          <h1 className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)] tracking-tight">
            {isSetup ? 'Set Admin Password' : 'Executive Briefing'}
          </h1>
          <p className="mt-2.5 text-sm text-[var(--ink-secondary)] leading-relaxed">
            {isSetup
              ? 'First-time access detected. Choose a password (8+ characters) to lock this private daily summary portal.'
              : 'Enter the owner password to view the daily financial digest, customize WhatsApp schedules, and query live records.'}
          </p>

          {authStatus === 'loading' ? (
            <div className="mt-8 py-6 text-center text-sm text-[var(--ink-muted)]">Checking access state...</div>
          ) : (
            <form onSubmit={isSetup ? handleSetup : handleLogin} className="mt-7 space-y-4">
              <div>
                <label htmlFor="exec-pw" className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">
                  {isSetup ? 'New Admin Password' : 'Admin Password'}
                </label>
                <input
                  id="exec-pw"
                  type="password"
                  autoComplete={isSetup ? 'new-password' : 'current-password'}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Enter password"
                  required
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-sm text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brass)]"
                />
              </div>

              {isSetup && (
                <div>
                  <label htmlFor="exec-pw-confirm" className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">
                    Confirm Password
                  </label>
                  <input
                    id="exec-pw-confirm"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPasswordInput}
                    onChange={(e) => setConfirmPasswordInput(e.target.value)}
                    placeholder="Re-enter password"
                    required
                    className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-sm text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brass)]"
                  />
                </div>
              )}

              {authError && (
                <p role="alert" className="text-xs font-medium text-[var(--status-crimson)] bg-[var(--status-crimson-bg)] px-3 py-2 rounded-lg">
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="w-full py-2.5 px-4 rounded-lg bg-[var(--ink-primary)] text-[var(--ink-on-dark)] text-sm font-semibold hover:bg-[#2F2A26] transition-colors cursor-pointer disabled:opacity-60"
              >
                {authBusy ? 'Verifying...' : isSetup ? 'Save Password & Unlock' : 'Unlock Briefing'}
              </button>

              <button
                type="button"
                onClick={onExitHome}
                className="w-full py-2 text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                Return to Storefront
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // --- LOADING / ERROR STATES ---
  if (loadingData && !summary) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-12 space-y-6">
        <div className="h-10 w-72 bg-[var(--bg-stone-elevated)] rounded animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((k) => (
            <div key={k} className="h-28 bg-[var(--bg-linen)] border border-[var(--border-hairline)] rounded-xl animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (dataError && !summary) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center space-y-4">
        <p className="text-sm text-[var(--status-crimson)]">{dataError}</p>
        <button
          type="button"
          onClick={() => fetchSummary(token)}
          className="px-4 py-2 rounded-lg bg-[var(--ink-primary)] text-[var(--ink-on-dark)] text-xs font-semibold cursor-pointer"
        >
          Retry Loading
        </button>
      </div>
    );
  }

  if (!summary) return null;

  const scheduleStr = `${String(summary.config.sendHourEat).padStart(2, '0')}:${String(summary.config.sendMinuteEat).padStart(2, '0')} EAT`;
  const maxChannelValue = Math.max(
    1,
    ...summary.marketing.channels.map((c) => Math.max(c.actualMpesaCollectedKes, c.agreedOrderValueKes))
  );
  const maxPurposeAmount = Math.max(
    1,
    ...Object.values(summary.revenue.mpesaByPurpose).map((p) => p.amountKes)
  );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
      {/* Executive Workspace Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 border-b border-[var(--border-hairline)] pb-6">
        <div>
          <p className="text-xs text-[var(--ink-muted)] flex flex-wrap items-center gap-2">
            <span>{summary.shopName}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{summary.eat.displayDate}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{summary.eat.displayTime}</span>
            <span aria-hidden="true">·</span>
            <span>Auto-send {summary.config.autoSendEnabled ? scheduleStr : 'paused'}</span>
          </p>
          <h1 className="mt-1.5 font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)] tracking-tight">
            Daily Executive Briefing
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          <button
            type="button"
            onClick={() => fetchSummary(token)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-linen)] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setCustomizerOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-linen)] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Settings2 className="w-3.5 h-3.5" />
            Customize
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-linen)] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
          <button
            type="button"
            onClick={handleSendWhatsAppNow}
            disabled={sendingWa}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--cta-emerald)] text-white text-xs font-semibold hover:bg-[var(--cta-emerald-hover)] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <Send className="w-3.5 h-3.5" />
            {sendingWa ? 'Sending...' : 'Send to WhatsApp'}
          </button>
          {authMode === 'claimed_password' && (
            <button
              type="button"
              onClick={() => {
                setPwModalOpen(true);
                setPwError(null);
                setPwNotice(null);
              }}
              aria-label="Change password"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-hairline)] text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Password
            </button>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-hairline)] text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Lock
          </button>
        </div>
      </div>

      {waNotice && (
        <div className="no-print text-xs font-medium text-[var(--cta-emerald)] bg-[var(--cta-emerald-soft)] border border-[var(--border-hairline)] px-4 py-2.5 rounded-lg flex items-center justify-between gap-4">
          <span>{waNotice}</span>
          <button type="button" onClick={() => setWaNotice(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Customizable Schedule & Sections Panel */}
      {customizerOpen && draftConfig && (
        <section className="no-print border border-[var(--border-strong)] bg-[var(--bg-linen)] rounded-xl p-6 space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                Customize Daily Summary & Schedule
              </h2>
              <p className="text-xs text-[var(--ink-secondary)] mt-1">
                Changes apply immediately to this briefing view and the formatted WhatsApp dispatch message.
              </p>
            </div>
            <button type="button" onClick={() => setCustomizerOpen(false)} className="p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
            <label className="flex items-center gap-3 cursor-pointer text-sm font-medium text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={draftConfig.autoSendEnabled}
                onChange={(e) => setDraftConfig({ ...draftConfig, autoSendEnabled: e.target.checked })}
                className="w-4 h-4 accent-[var(--cta-emerald)]"
              />
              Enable automatic daily send
            </label>

            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Daily Send Time (EAT)</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={draftConfig.sendHourEat}
                  onChange={(e) => setDraftConfig({ ...draftConfig, sendHourEat: Number(e.target.value) })}
                  className="w-20 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-sm font-mono-code tabular-nums"
                />
                <span className="text-xs text-[var(--ink-muted)]">:</span>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={draftConfig.sendMinuteEat}
                  onChange={(e) => setDraftConfig({ ...draftConfig, sendMinuteEat: Number(e.target.value) })}
                  className="w-20 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-sm font-mono-code tabular-nums"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Low-Stock Alert Threshold (m)</label>
              <input
                type="number"
                min={1}
                max={100}
                step={0.5}
                value={draftConfig.lowStockThresholdMeters}
                onChange={(e) => setDraftConfig({ ...draftConfig, lowStockThresholdMeters: Number(e.target.value) })}
                className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-sm font-mono-code tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Lead Response SLA (min)</label>
              <input
                type="number"
                min={5}
                max={240}
                value={draftConfig.slaThresholdMinutes}
                onChange={(e) => setDraftConfig({ ...draftConfig, slaThresholdMinutes: Number(e.target.value) })}
                className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-sm font-mono-code tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">
              WhatsApp Recipients (comma-separated East Africa numbers)
            </label>
            <input
              type="text"
              value={recipientText}
              onChange={(e) => setRecipientText(e.target.value)}
              placeholder="+254722884100"
              className="w-full max-w-xl px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-sm font-mono-code"
            />
          </div>

          <div>
            <p className="text-xs font-medium text-[var(--ink-secondary)] mb-2.5">Included Report Sections</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {SECTION_OPTIONS.map((opt) => (
                <label
                  key={opt.key}
                  className="flex items-start gap-2.5 py-2 border-b border-[var(--border-hairline)] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={draftConfig.includedSections[opt.key]}
                    onChange={(e) =>
                      setDraftConfig({
                        ...draftConfig,
                        includedSections: { ...draftConfig.includedSections, [opt.key]: e.target.checked },
                      })
                    }
                    className="mt-0.5 w-4 h-4 accent-[var(--ink-primary)]"
                  />
                  <span>
                    <span className="block text-xs font-semibold text-[var(--ink-primary)]">{opt.label}</span>
                    <span className="block text-[11px] text-[var(--ink-muted)] leading-snug">{opt.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <span className="text-xs text-[var(--ink-secondary)]">{configNotice ?? ''}</span>
            <button
              type="button"
              onClick={handleSaveConfig}
              disabled={savingConfig}
              className="px-4 py-2 rounded-lg bg-[var(--ink-primary)] text-[var(--ink-on-dark)] text-xs font-semibold hover:bg-[#2F2A26] transition-colors cursor-pointer disabled:opacity-60"
            >
              {savingConfig ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        </section>
      )}

      {/* 4-Column Executive KPI Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="border border-[var(--border-hairline)] bg-[var(--bg-linen)] rounded-xl p-5">
          <p className="text-xs text-[var(--ink-muted)]">Paid Today (EAT)</p>
          <p className="mt-2 font-mono-code text-2xl font-semibold text-[var(--cta-emerald)] tabular-nums">
            {formatKes(summary.revenue.paidTodayEatKes)}
          </p>
          <p className="mt-1.5 text-xs text-[var(--ink-secondary)] tabular-nums">
            This month ({summary.eat.displayMonth}): {formatKes(summary.revenue.paidThisMonthEatKes)} · All-time {formatKes(summary.revenue.completedMpesaKes)}
          </p>
        </div>

        <div className="border border-[var(--border-hairline)] bg-[var(--bg-linen)] rounded-xl p-5">
          <p className="text-xs text-[var(--ink-muted)]">Open Quote Estimates</p>
          <p className="mt-2 font-mono-code text-2xl font-semibold text-[var(--ink-primary)] tabular-nums">
            {formatKes(summary.pipeline.pipelineMidpointKes)}
          </p>
          <p className="mt-1.5 text-xs text-[var(--ink-secondary)] tabular-nums">
            {summary.pipeline.activeQuotesCount} open quotes · Avg {formatKes(summary.pipeline.avgQuoteMidpointKes)}
          </p>
        </div>

        <div className="border border-[var(--border-hairline)] bg-[var(--bg-linen)] rounded-xl p-5">
          <p className="text-xs text-[var(--ink-muted)]">Owed on Active Orders</p>
          <p className="mt-2 font-mono-code text-2xl font-semibold text-[var(--ink-primary)] tabular-nums">
            {formatKes(summary.revenue.outstandingBalancesKes)}
          </p>
          <p className="mt-1.5 text-xs text-[var(--ink-secondary)] tabular-nums">
            {summary.revenue.ordersWithBalanceCount} order{summary.revenue.ordersWithBalanceCount === 1 ? '' : 's'} owing
            {summary.revenue.readyToCollectCount > 0 ? ` · ${formatKes(summary.revenue.readyToCollectKes)} ready` : ''}
          </p>
        </div>

        <div className="border border-[var(--border-hairline)] bg-[var(--bg-linen)] rounded-xl p-5">
          <p className="text-xs text-[var(--ink-muted)]">Open SLA Breaches</p>
          <p
            className={`mt-2 font-mono-code text-2xl font-semibold tabular-nums ${
              summary.staffSla.activeBreachedCount > 0 ? 'text-[var(--status-crimson)]' : 'text-[var(--cta-emerald)]'
            }`}
          >
            {summary.staffSla.activeBreachedCount}
          </p>
          <p className="mt-1.5 text-xs text-[var(--ink-secondary)] tabular-nums">
            Over {summary.staffSla.slaThresholdMinutes}m · {summary.inventory.lowStockFabrics.length} low SKU{summary.inventory.lowStockFabrics.length === 1 ? '' : 's'} &lt;{summary.inventory.lowStockThresholdMeters}m
            {summary.inventory.flaggedLowFabrics.length > 0 ? ` · ${summary.inventory.flaggedLowFabrics.length} flagged` : ''}
          </p>
        </div>
      </section>

      {/* Segmented Workspace Tabs */}
      <div className="no-print flex items-center gap-1 p-1 bg-[var(--bg-linen)] border border-[var(--border-hairline)] rounded-lg overflow-x-auto w-fit max-w-full">
        {(
          [
            { id: 'overview', label: 'Overview & Team' },
            { id: 'marketing', label: 'Marketing & Cash' },
            { id: 'operations', label: 'Orders & Stock' },
            { id: 'dealers', label: 'Wholesale Dealers' },
            { id: 'fullreport', label: 'Full Report & PDF' },
            { id: 'whatsapp', label: 'WhatsApp Dispatch' },
            { id: 'inquiry', label: 'Ask Live Ledger' },
          ] as Array<{ id: VaultTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === tab.id
                ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)]'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: OVERVIEW & TEAM */}
      {activeTab === 'overview' && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Team SLA Table */}
            {summary.config.includedSections.staffSla && (
              <section className="lg:col-span-7 border border-[var(--border-hairline)] rounded-xl bg-white/70 p-6">
                <div className="flex items-baseline justify-between gap-4 mb-4">
                  <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                    Team & Response SLA
                  </h2>
                  <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                    Target ≤ {summary.staffSla.slaThresholdMinutes} min
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-[var(--border-hairline)] text-xs text-[var(--ink-muted)]">
                        <th className="py-2.5 pr-4 font-medium">Team Member</th>
                        <th className="py-2.5 px-3 font-medium text-right">Won Orders</th>
                        <th className="py-2.5 px-3 font-medium text-right">Visits / Follow-up</th>
                        <th className="py-2.5 px-3 font-medium text-right">Overdue</th>
                        <th className="py-2.5 pl-3 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)]">
                      {summary.staffSla.salesmen.map((s) => (
                        <tr key={s.userId} className="hover:bg-[var(--bg-linen)]/60 transition-colors">
                          <td className="py-3 pr-4">
                            <p className="font-medium text-[var(--ink-primary)]">
                              {s.fullName}
                              {s.role === 'owner' ? ' (Owner)' : ''}
                            </p>
                            <p className="text-xs text-[var(--ink-muted)]">{s.desk}</p>
                          </td>
                          <td className="py-3 px-3 text-right font-mono-code tabular-nums text-xs">
                            {s.convertedCount}
                            {s.wonRevenueKes > 0 ? ` · KES ${Math.round(s.wonRevenueKes).toLocaleString('en-KE')}` : ''}
                          </td>
                          <td className="py-3 px-3 text-right font-mono-code tabular-nums text-xs">
                            {s.visitBookedCount} visit · {s.openFollowUpCount} call{s.lostCount > 0 ? ` · ${s.lostCount} lost` : ''}
                          </td>
                          <td className="py-3 px-3 text-right font-mono-code tabular-nums text-xs">
                            {s.overdueCount > 0 ? `${s.overdueCount} (${s.overdueLeadCodes.join(', ')})` : '0'}
                          </td>
                          <td className="py-3 pl-3 text-xs font-medium whitespace-nowrap">
                            {s.status === 'attention' ? (
                              <span className="text-[var(--status-crimson)]">Needs follow-up</span>
                            ) : s.status === 'watch' ? (
                              <span className="text-[var(--status-amber)]">Watch</span>
                            ) : (
                              <span className="text-[var(--cta-emerald)]">On track</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* Action Priorities */}
            {summary.config.includedSections.recommendations && (
              <section className="lg:col-span-5 border border-[var(--border-hairline)] rounded-xl bg-[var(--bg-linen)] p-6">
                <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)] mb-4">
                  Priority Queue
                </h2>
                {summary.recommendations.length === 0 ? (
                  <p className="text-sm text-[var(--ink-secondary)]">No urgent items flagged in today&apos;s ledger.</p>
                ) : (
                  <ul className="divide-y divide-[var(--border-hairline)]">
                    {summary.recommendations.map((rec, i) => (
                      <li key={i} className="py-3.5 first:pt-0 last:pb-0">
                        <p className="text-xs text-[var(--ink-muted)] flex items-center gap-2">
                          <span
                            className={`font-semibold ${
                              rec.severity === 'high'
                                ? 'text-[var(--status-crimson)]'
                                : rec.severity === 'medium'
                                  ? 'text-[var(--status-amber)]'
                                  : 'text-[var(--ink-secondary)]'
                            }`}
                          >
                            {rec.severity === 'high' ? 'High' : rec.severity === 'medium' ? 'Medium' : 'Review'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{rec.category}</span>
                        </p>
                        <p className="mt-0.5 text-sm font-semibold text-[var(--ink-primary)]">{rec.title}</p>
                        <p className="mt-0.5 text-xs text-[var(--ink-secondary)] leading-relaxed">{rec.detail}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>

          {/* Pipeline Funnel & Tailoring Floor */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {summary.config.includedSections.pipeline && (
              <section className="border border-[var(--border-hairline)] rounded-xl bg-white/70 p-6 space-y-5">
                <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                  Quote Funnel & Top Estates
                </h2>
                <div className="grid grid-cols-4 gap-3 text-center">
                  {(
                    [
                      ['New', summary.pipeline.byStatus.new],
                      ['Contacted', summary.pipeline.byStatus.contacted],
                      ['Visit Booked', summary.pipeline.byStatus.visit_booked],
                      ['Converted', summary.pipeline.byStatus.converted],
                    ] as Array<[string, number]>
                  ).map(([label, val]) => (
                    <div key={label} className="py-3 border-t border-b border-[var(--border-hairline)]">
                      <p className="font-mono-code text-xl font-semibold text-[var(--ink-primary)] tabular-nums">{val}</p>
                      <p className="text-[11px] text-[var(--ink-muted)] mt-0.5">{label}</p>
                    </div>
                  ))}
                </div>
                <div>
                  <p className="text-xs font-medium text-[var(--ink-muted)] mb-2">Highest Pipeline Estates</p>
                  <div className="space-y-2">
                    {summary.pipeline.topEstates.map((est) => (
                      <div key={est.estate} className="flex items-center justify-between text-sm py-1.5 border-b border-[var(--border-hairline)] last:border-b-0">
                        <span className="text-[var(--ink-primary)]">{est.estate}</span>
                        <span className="font-mono-code text-xs text-[var(--ink-secondary)] tabular-nums">
                          {est.quotesCount} quotes · {formatKes(est.midpointKes)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            )}

            {summary.config.includedSections.fundiFloor && (
              <section className="border border-[var(--border-hairline)] rounded-xl bg-white/70 p-6 space-y-5">
                <div className="flex items-baseline justify-between gap-4">
                  <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                    Tailoring Floor & Order Stages
                  </h2>
                  <span className="font-mono-code text-xs text-[var(--ink-secondary)] tabular-nums">
                    {summary.fundiFloor.completedTickets}/{summary.fundiFloor.totalTickets} tickets done ({summary.fundiFloor.completionPct}%)
                  </span>
                </div>
                <div className="w-full h-2.5 bg-[var(--bg-stone-elevated)] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[var(--cta-emerald)] transition-all"
                    style={{ width: `${summary.fundiFloor.completionPct}%` }}
                  />
                </div>
                <p className="text-xs text-[var(--ink-secondary)]">
                  {summary.fundiFloor.pendingTicketCodes.length > 0
                    ? `In progress on floor: ${summary.fundiFloor.pendingTicketCodes.join(', ')}`
                    : 'All active tailoring job tickets are signed off.'}
                </p>

                <div className="pt-2 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                  {(['visit_booked', 'measured', 'cutting', 'tailoring', 'qc_ready', 'dispatched'] as const).map((st) => (
                    <div key={st} className="flex items-center justify-between py-2 border-b border-[var(--border-hairline)]">
                      <span className="capitalize text-[var(--ink-secondary)]">{st.replace('_', ' ')}</span>
                      <span className="font-mono-code font-semibold text-[var(--ink-primary)] tabular-nums">
                        {summary.ordersLogistics.stageCounts[st]}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: MARKETING & CASH */}
      {activeTab === 'marketing' && (
        <div className="space-y-8">
          {summary.config.includedSections.marketing && (
            <section className="border border-[var(--border-hairline)] rounded-xl bg-white/70 p-6 space-y-5">
              <div>
                <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                  Channel Attribution: Actual M-Pesa vs Order Book
                </h2>
                <p className="text-xs text-[var(--ink-secondary)] mt-1">{summary.marketing.attributionNote}</p>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)] text-xs text-[var(--ink-muted)]">
                      <th className="py-2.5 pr-4 font-medium">Channel</th>
                      <th className="py-2.5 px-3 font-medium text-right">Quotes</th>
                      <th className="py-2.5 px-3 font-medium text-right">Booked</th>
                      <th className="py-2.5 px-3 font-medium text-right">Paid Orders</th>
                      <th className="py-2.5 px-3 font-medium text-right">Conv.</th>
                      <th className="py-2.5 px-3 font-medium text-right">Order Book</th>
                      <th className="py-2.5 pl-3 font-medium text-right">Actual M-Pesa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {summary.marketing.channels.map((ch) => (
                      <tr key={ch.channel} className="hover:bg-[var(--bg-linen)]/60">
                        <td className="py-3 pr-4">
                          <p className="font-medium text-[var(--ink-primary)]">{ch.label}</p>
                          <div className="mt-1.5 flex flex-col gap-1 w-40">
                            <div className="h-1.5 bg-[var(--bg-stone-elevated)] rounded-full overflow-hidden">
                              <div
                                className="h-full bg-[var(--cta-emerald)]"
                                style={{ width: `${Math.max(0, (ch.actualMpesaCollectedKes / maxChannelValue) * 100)}%` }}
                              />
                            </div>
                            <div className="h-1 bg-[var(--bg-stone-elevated)] rounded-full overflow-hidden">
                              <div
                                className="h-full bg-[var(--accent-brass)]"
                                style={{ width: `${Math.max(0, (ch.agreedOrderValueKes / maxChannelValue) * 100)}%` }}
                              />
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono-code text-xs tabular-nums">{ch.leadsCount}</td>
                        <td className="py-3 px-3 text-right font-mono-code text-xs tabular-nums">{ch.visitsBooked}</td>
                        <td className="py-3 px-3 text-right font-mono-code text-xs tabular-nums">{ch.paidOrders}</td>
                        <td className="py-3 px-3 text-right font-mono-code text-xs tabular-nums">{ch.conversionPct}%</td>
                        <td className="py-3 px-3 text-right font-mono-code text-xs tabular-nums text-[var(--ink-secondary)]">
                          {formatKes(ch.agreedOrderValueKes)}
                        </td>
                        <td className="py-3 pl-3 text-right font-mono-code text-xs font-semibold tabular-nums text-[var(--ink-primary)]">
                          {formatKes(ch.actualMpesaCollectedKes)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-[var(--ink-muted)]">
                Green bar = Completed M-Pesa receipts attributed to channel · Brass bar = Total agreed order value (including balances & B2B).
              </p>
            </section>
          )}

          {summary.config.includedSections.revenue && (
            <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="border border-[var(--border-hairline)] rounded-xl bg-white/70 p-6 space-y-4">
                <h3 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                  M-Pesa Collections by Purpose
                </h3>
                <div className="space-y-3.5">
                  {(
                    [
                      ['visit_fee', 'Home Visit Fees'],
                      ['deposit', 'Order Deposits'],
                      ['balance', 'Final Balances'],
                      ['b2b_invoice', 'B2B Invoices'],
                    ] as const
                  ).map(([key, label]) => {
                    const row = summary.revenue.mpesaByPurpose[key];
                    return (
                      <div key={key}>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-[var(--ink-primary)] font-medium">
                            {label} · {row.count} receipt(s)
                          </span>
                          <span className="font-mono-code tabular-nums text-[var(--ink-primary)]">
                            {formatKes(row.amountKes)}
                          </span>
                        </div>
                        <div className="h-2 bg-[var(--bg-stone-elevated)] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[var(--ink-primary)]"
                            style={{ width: `${Math.max(0, (row.amountKes / maxPurposeAmount) * 100)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="border border-[var(--border-hairline)] rounded-xl bg-[var(--bg-linen)] p-6 space-y-4">
                <h3 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                  Receivables & B2B Credit
                </h3>
                <div className="divide-y divide-[var(--border-hairline)] text-sm">
                  <div className="py-2.5 flex justify-between">
                    <span className="text-[var(--ink-secondary)]">Retail Order Book</span>
                    <span className="font-mono-code tabular-nums font-medium">{formatKes(summary.revenue.retailOrdersValueKes)}</span>
                  </div>
                  <div className="py-2.5 flex justify-between">
                    <span className="text-[var(--ink-secondary)]">Wholesale B2B Order Book</span>
                    <span className="font-mono-code tabular-nums font-medium">{formatKes(summary.revenue.wholesaleOrdersValueKes)}</span>
                  </div>
                  <div className="py-2.5 flex justify-between">
                    <span className="text-[var(--ink-secondary)]">Deposits Recorded</span>
                    <span className="font-mono-code tabular-nums font-medium">{formatKes(summary.revenue.totalDepositsRecordedKes)}</span>
                  </div>
                  <div className="py-2.5 flex justify-between">
                    <span className="text-[var(--ink-secondary)]">Owed on Active Orders</span>
                    <span className="font-mono-code tabular-nums font-semibold text-[var(--status-amber)]">
                      {formatKes(summary.revenue.outstandingBalancesKes)}
                    </span>
                  </div>
                  <div className="py-2.5 flex justify-between">
                    <span className="text-[var(--ink-secondary)]">B2B 14-Day Credit Utilization</span>
                    <span className="font-mono-code tabular-nums">
                      {formatKes(summary.revenue.b2bCreditUsedKes)} / {formatKes(summary.revenue.b2bCreditLimitKes)}
                    </span>
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 3: ORDERS & STOCK */}
      {activeTab === 'operations' && (
        <div className="space-y-8">
          <section className="border border-[var(--border-hairline)] rounded-xl bg-white/70 p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                Active Orders & Waybills
              </h2>
              <div className="flex flex-wrap items-center gap-2 no-print">
                <input
                  type="text"
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  placeholder="Search order, client, estate..."
                  className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-xs"
                />
                <select
                  value={orderStageFilter}
                  onChange={(e) => setOrderStageFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-xs"
                >
                  <option value="all">All stages</option>
                  <option value="visit_booked">Visit booked</option>
                  <option value="measured">Measured</option>
                  <option value="cutting">Cutting</option>
                  <option value="tailoring">Tailoring</option>
                  <option value="qc_ready">QC ready</option>
                  <option value="dispatched">Dispatched</option>
                  <option value="installed">Installed</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-xs text-[var(--ink-muted)]">
                    <th className="py-2.5 pr-4 font-medium">Order</th>
                    <th className="py-2.5 px-3 font-medium">Client / Destination</th>
                    <th className="py-2.5 px-3 font-medium">Stage</th>
                    <th className="py-2.5 px-3 font-medium text-right">Agreed</th>
                    <th className="py-2.5 px-3 font-medium text-right">Balance</th>
                    <th className="py-2.5 pl-3 font-medium">Waybill / Channel</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {filteredOrders.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-xs text-[var(--ink-muted)]">
                        No orders match your current search filter.
                      </td>
                    </tr>
                  ) : (
                    filteredOrders.map((o) => (
                      <tr key={o.id} className="hover:bg-[var(--bg-linen)]/60">
                        <td className="py-3 pr-4 font-mono-code text-xs font-semibold">{o.orderCode}</td>
                        <td className="py-3 px-3">
                          <p className="text-sm text-[var(--ink-primary)]">{o.customerName}</p>
                          <p className="text-xs text-[var(--ink-muted)]">{o.estateOrTown}</p>
                        </td>
                        <td className="py-3 px-3 text-xs capitalize text-[var(--ink-secondary)]">
                          {o.status.replace('_', ' ')}
                        </td>
                        <td className="py-3 px-3 text-right font-mono-code text-xs tabular-nums">{formatKes(o.totalAgreedKes)}</td>
                        <td className="py-3 px-3 text-right font-mono-code text-xs tabular-nums font-semibold">
                          {formatKes(o.balanceKes)}
                        </td>
                        <td className="py-3 pl-3 text-xs text-[var(--ink-secondary)]">
                          {o.waybillCode ? `${o.busCompany} · ${o.waybillCode}` : o.sourceChannel}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="border border-[var(--border-hairline)] rounded-xl bg-white/70 p-6 space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-4">
              <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                Inventory &amp; Reorder Watchlist
              </h2>
              <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                SKUs under {summary.inventory.lowStockThresholdMeters}m (total or best dye lot) · {summary.inventory.totalUnreservedMeters.toLocaleString()}m total available across {summary.inventory.totalRollsCount} rolls
              </span>
            </div>
            {summary.inventory.lowStockFabrics.length === 0 &&
            summary.inventory.flaggedLowFabrics.length === 0 &&
            summary.inventory.remnantRolls.length === 0 ? (
              <p className="text-sm text-[var(--ink-secondary)]">
                All fabrics have healthy stock above {summary.inventory.lowStockThresholdMeters}m in a single dye lot and none are flagged low.
              </p>
            ) : (
              <div className="space-y-4">
                {summary.inventory.lowStockFabrics.length === 0 && summary.inventory.flaggedLowFabrics.length === 0 && (
                  <p className="text-sm text-[var(--cta-emerald)] font-medium">
                    All {summary.inventory.publishedFabricsCount} items are in stock (≥{summary.inventory.lowStockThresholdMeters}m per dye lot — no reorders needed).
                  </p>
                )}

                {summary.inventory.lowStockFabrics.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-[var(--border-hairline)] text-xs text-[var(--ink-muted)]">
                          <th className="py-2 pr-4 font-medium">SKU</th>
                          <th className="py-2 px-3 font-medium">Fabric</th>
                          <th className="py-2 px-3 font-medium">Reason</th>
                          <th className="py-2 px-3 font-medium text-right">Best Dye Lot</th>
                          <th className="py-2 pl-3 font-medium text-right">Total Unreserved</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-hairline)]">
                        {summary.inventory.lowStockFabrics.map((f) => (
                          <tr key={f.fabricId}>
                            <td className="py-2.5 pr-4 font-mono-code text-xs font-semibold">{f.fabricSku}</td>
                            <td className="py-2.5 px-3 text-xs text-[var(--ink-primary)]">
                              {f.fabricName} ({f.rollCount} roll{f.rollCount === 1 ? '' : 's'})
                            </td>
                            <td className="py-2.5 px-3 text-xs font-semibold text-[var(--status-crimson)]">
                              {f.reason === 'dye_lot_fragmented'
                                ? `Best lot < ${summary.inventory.lowStockThresholdMeters}m`
                                : `Total < ${summary.inventory.lowStockThresholdMeters}m`}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-code text-xs tabular-nums">
                              {f.bestDyeLot ?? '—'} ({f.maxDyeLotMeters.toFixed(1)}m)
                            </td>
                            <td className="py-2.5 pl-3 text-right font-mono-code text-xs font-semibold text-[var(--status-crimson)] tabular-nums">
                              {f.totalUnreservedMeters.toFixed(1)}m
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {summary.inventory.flaggedLowFabrics.length > 0 && (
                  <div className="rounded-lg border border-[var(--status-amber)]/35 bg-[var(--bg-linen)] p-4 space-y-2">
                    <p className="text-xs font-semibold text-[var(--status-amber)]">Manually Flagged Low</p>
                    <ul className="divide-y divide-[var(--border-hairline)] text-xs">
                      {summary.inventory.flaggedLowFabrics.map((f) => (
                        <li key={f.fabricId} className="py-1.5 flex items-center justify-between gap-3">
                          <span className="font-mono-code font-semibold text-[var(--ink-primary)]">
                            {f.fabricSku} · {f.fabricName}
                          </span>
                          <span className="tabular-nums text-[var(--ink-secondary)]">{f.unreservedMeters.toFixed(1)}m available (marked manually)</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {summary.inventory.remnantRolls.length > 0 && (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4 space-y-2">
                    <p className="text-xs font-semibold text-[var(--ink-secondary)]">
                      End-of-Roll Remnants (Cut First — Parent SKU Still In Stock)
                    </p>
                    <ul className="divide-y divide-[var(--border-hairline)] text-xs">
                      {summary.inventory.remnantRolls.map((r) => (
                        <li key={r.rollId} className="py-1.5 flex items-center justify-between gap-3">
                          <span className="text-[var(--ink-primary)]">
                            <span className="font-mono-code font-semibold">{r.rollCode}</span> · {r.fabricName} (Lot {r.dyeLot})
                          </span>
                          <span className="tabular-nums text-[var(--ink-muted)]">
                            {r.unreservedMeters.toFixed(1)}m on bolt · {r.skuTotalMeters.toFixed(1)}m total in SKU
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB: WHOLESALE DEALERS */}
      {activeTab === 'dealers' && (
        <DealersManagerTab
          token={token}
          onUnauthorized={() => {
            setToken(null);
            setSummary(null);
            setAuthError('Your session expired. Sign in again.');
          }}
          onDataChanged={() => fetchSummary(token)}
        />
      )}

      {/* TAB: FULL ON-DEMAND REPORT & COLORFUL PDF */}
      {activeTab === 'fullreport' && (
        <ComprehensiveReportsPanel
          mode="executive"
          executiveToken={token}
          defaultShowFullReport
          onNotify={(msg) => setWaNotice(msg)}
        />
      )}

      {/* TAB 4: WHATSAPP DISPATCH STUDIO */}
      {activeTab === 'whatsapp' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-7 border border-[var(--border-strong)] bg-[var(--bg-espresso-dark)] text-[var(--ink-on-dark)] rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-dark-subtle)] pb-4">
              <div>
                <h2 className="font-serif-editorial text-2xl font-semibold">Formatted WhatsApp Brief</h2>
                <p className="text-xs text-[var(--ink-on-dark-muted)] mt-0.5 tabular-nums">
                  Recipients: {summary.config.recipientPhones.join(', ')} · Auto-send {summary.config.autoSendEnabled ? scheduleStr : 'off'}
                </p>
              </div>
              <div className="flex items-center gap-2 no-print">
                <button
                  type="button"
                  onClick={handleCopyWhatsApp}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-dark-subtle)] text-xs text-[var(--ink-on-dark)] hover:bg-[var(--bg-espresso-card)] cursor-pointer whitespace-nowrap"
                >
                  {copiedWa ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedWa ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={handleSendWhatsAppNow}
                  disabled={sendingWa}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--cta-emerald)] text-white text-xs font-semibold hover:bg-[var(--cta-emerald-hover)] cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  <Send className="w-3.5 h-3.5" />
                  {sendingWa ? 'Sending...' : 'Send Now'}
                </button>
              </div>
            </div>

            <pre className="whitespace-pre-wrap font-mono-code text-xs leading-relaxed text-[#EDE8E0] bg-[var(--bg-espresso-card)] rounded-lg p-5 max-h-[540px] overflow-y-auto">
              {summary.whatsappFormattedText}
            </pre>
          </section>

          <section className="lg:col-span-5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] rounded-xl p-6 space-y-4">
            <h3 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
              Dispatch History
            </h3>
            {history.length === 0 ? (
              <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">
                No daily summaries have been dispatched yet in this session. Automatic sends run at {scheduleStr} when enabled, or click Send Now to deliver immediately.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)]">
                {history.map((rec) => (
                  <li key={rec.id} className="py-3 first:pt-0">
                    <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                      {rec.trigger === 'scheduled_eat' ? 'Scheduled EAT' : rec.trigger === 'manual_portal' ? 'Manual Portal' : 'WhatsApp Command'} · {rec.summaryDateEat}
                    </p>
                    <p className="text-xs font-medium text-[var(--ink-primary)] mt-0.5 font-mono-code">
                      To: {rec.recipients.join(', ')}
                    </p>
                    <p className="text-[11px] text-[var(--ink-secondary)] mt-1 line-clamp-2">
                      {rec.messagePreview}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* TAB 5: EXECUTIVE INQUIRY & PROMPT CONSOLE */}
      {activeTab === 'inquiry' && (
        <section className="border border-[var(--border-hairline)] rounded-xl bg-white/80 p-6 space-y-5">
          <div>
            <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
              Ask Your Live Business Ledger
            </h2>
            <p className="text-xs text-[var(--ink-secondary)] mt-1">
              Every answer is grounded strictly in live orders, leads, completed M-Pesa receipts, roll stock, and staff SLA records.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {SUGGESTED_PROMPTS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => submitInquiry(p)}
                disabled={inquiryLoading}
                className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-linen)] text-xs text-[var(--ink-primary)] hover:border-[var(--accent-brass)] hover:bg-[var(--accent-brass-soft)] transition-colors cursor-pointer disabled:opacity-60"
              >
                {p}
              </button>
            ))}
          </div>

          <div className="space-y-4 max-h-[520px] overflow-y-auto pr-1">
            {inquiryThread.length === 0 && (
              <div className="py-10 text-center text-sm text-[var(--ink-muted)] border-t border-b border-[var(--border-hairline)]">
                Ask any question below or click a suggested prompt above for verified numbers and actionable feedback.
              </div>
            )}

            {inquiryThread.map((item, idx) => (
              <div key={idx} className="space-y-3 border-b border-[var(--border-hairline)] pb-5 last:border-b-0">
                <p className="text-sm font-semibold text-[var(--ink-primary)]">{item.question}</p>
                <p className="text-sm text-[var(--ink-secondary)] whitespace-pre-line leading-relaxed">{item.answer}</p>

                {item.highlights.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                    {item.highlights.map((h, hi) => (
                      <div key={hi} className="bg-[var(--bg-linen)] border border-[var(--border-hairline)] rounded-lg px-3 py-2">
                        <p className="text-[11px] text-[var(--ink-muted)]">{h.label}</p>
                        <p className="font-mono-code text-xs font-semibold text-[var(--ink-primary)] tabular-nums mt-0.5">
                          {h.value}
                        </p>
                        {h.note && <p className="text-[10px] text-[var(--ink-muted)] mt-0.5">{h.note}</p>}
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)] pt-1">
                  <span>
                    Source: {item.engine === 'gemini_grounded' ? 'Gemini synthesis grounded in live ledger' : 'Verified live ledger calculations'}
                    {item.engineNote ? ` · ${item.engineNote}` : ''}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {item.followUps.slice(0, 2).map((fu) => (
                      <button
                        key={fu}
                        type="button"
                        onClick={() => submitInquiry(fu)}
                        className="underline underline-offset-2 hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        {fu}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ))}
            <div ref={threadEndRef} />
          </div>

          {inquiryError && (
            <p role="alert" className="text-xs font-medium text-[var(--status-crimson)]">
              {inquiryError}
            </p>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitInquiry();
            }}
            className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-[var(--border-hairline)]"
          >
            <input
              type="text"
              value={inquiryInput}
              onChange={(e) => setInquiryInput(e.target.value)}
              placeholder="Ask about sales, salesmen, M-Pesa, stock, estates, or any #ORD code..."
              className="flex-1 px-4 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-sm text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brass)]"
            />
            <button
              type="submit"
              disabled={inquiryLoading || !inquiryInput.trim()}
              className="px-5 py-2.5 rounded-lg bg-[var(--ink-primary)] text-[var(--ink-on-dark)] text-sm font-semibold hover:bg-[#2F2A26] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {inquiryLoading ? 'Analyzing...' : 'Ask Ledger'}
            </button>
          </form>
        </section>
      )}

      {/* Change Password Dialog */}
      {pwModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4 no-print">
          <div className="w-full max-w-sm bg-[var(--bg-alabaster)] border border-[var(--border-strong)] rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-serif-editorial text-2xl font-semibold">Change Admin Password</h3>
              <button type="button" onClick={() => setPwModalOpen(false)} className="p-1 text-[var(--ink-muted)] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleChangePassword} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Current Password</label>
                <input
                  type="password"
                  required
                  value={currentPw}
                  onChange={(e) => setCurrentPw(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">New Password (8+ chars)</label>
                <input
                  type="password"
                  required
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm"
                />
              </div>
              {pwError && <p className="text-xs text-[var(--status-crimson)]">{pwError}</p>}
              {pwNotice && <p className="text-xs text-[var(--cta-emerald)]">{pwNotice}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPwModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg border border-[var(--border-hairline)] text-xs cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-[var(--ink-primary)] text-[var(--ink-on-dark)] text-xs font-semibold cursor-pointer"
                >
                  Update Password
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
