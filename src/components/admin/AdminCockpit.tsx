import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Download,
  FlaskConical,
  ImagePlus,
  LogOut,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Truck,
  X,
} from 'lucide-react';
import type { CatalogIngestTrace, UploadedWhatsAppMedia } from '../../lib/ai/catalog-parser.ts';
import type { AdminBotReply } from '../../lib/ai/whatsapp-admin-router.ts';
import type {
  FabricRoll,
  InstallationGalleryItem,
  Lead,
  LowStockAlert,
  Order,
  SlaEscalationLog,
  User,
} from '../../lib/db/types.ts';
import { authFetch, logOut } from '../../lib/firebase.ts';
import type { ChannelAttributionRow } from '../../lib/leads.ts';
import { formatKes } from '../../lib/router.ts';
import type { EnrichedFabric } from '../storefront/CollectionGrid.tsx';
import { PhotoUploadControl } from './PhotoUploadControl.tsx';

interface AdminOverviewData {
  kpis: {
    todayMpesaKes: number;
    openPipelineKes: number;
    slaBreachesCount: number;
    lowStockCount: number;
  };
  attribution: ChannelAttributionRow[];
  leads: Lead[];
  orders: Order[];
  fabrics: EnrichedFabric[];
  rolls: FabricRoll[];
  users: User[];
  slaLogs: SlaEscalationLog[];
  lowStockAlerts: LowStockAlert[];
  outbox: Array<{ id: string; to: string; message: string; channel: string; createdAt: string }>;
  pulseDigest: {
    timestampEat: string;
    totalQuotes: number;
    pipelineValueKes: number;
    claimedCount: number;
    breachedCount: number;
    mpesaCollectedKes: number;
    lowRollsCount: number;
    whatsappDigestText: string;
  };
}

interface QaDiagnosticResponse {
  allPassed: boolean;
  ranAt: string;
  checks: Array<{ name: string; category: string; passed: boolean; detail: string; durationMs: number }>;
}

const SAMPLE_SWATCH_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 320"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#221916"/><stop offset="28%" stop-color="#4A342C"/><stop offset="52%" stop-color="#2A1E1A"/><stop offset="78%" stop-color="#583E35"/><stop offset="100%" stop-color="#211815"/></linearGradient></defs><rect width="400" height="320" fill="url(#g)"/><rect y="0" width="400" height="16" fill="#B8925A"/><text x="24" y="286" fill="#F7F4EF" font-family="sans-serif" font-size="14" opacity="0.85">Sample Pic 1: Turkish Velvet Bolt</text></svg>`
  );

const SAMPLE_INSTALL_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 360"><rect width="480" height="360" fill="#F2EDE3"/><rect x="40" y="36" width="400" height="230" fill="#DFECF5" stroke="#B8925A" stroke-width="4"/><rect x="40" y="36" width="96" height="250" fill="#3B2922"/><rect x="344" y="36" width="96" height="250" fill="#3B2922"/><rect x="136" y="36" width="208" height="230" fill="#FAF8F5" fill-opacity="0.45"/><rect y="286" width="480" height="74" fill="#DDD2C0"/><text x="24" y="332" fill="#1C1917" font-family="sans-serif" font-size="14">Sample Pic 2: Kilimani Client Installation</text></svg>`
  );

const SAMPLE_VELVET_MEDIA: UploadedWhatsAppMedia[] = [
  { name: 'turkish_velvet_swatch.svg', dataUrl: SAMPLE_SWATCH_SVG, roleHint: 'product' },
  { name: 'kilimani_install_example.svg', dataUrl: SAMPLE_INSTALL_SVG, roleHint: 'installation' },
];

const BOT_PRESETS: Array<{
  label: string;
  fault: 'none' | 'timeout' | 'malformed_json';
  text: string;
  images?: UploadedWhatsAppMedia[];
}> = [
  {
    label: '1800metres + 2 Pics (Exact)',
    fault: 'none',
    text: 'Turkish velvet curtains 1800metres new stock, installation example pics are above',
    images: SAMPLE_VELVET_MEDIA,
  },
  {
    label: 'Conversational: Change Prices',
    fault: 'none',
    text: 'I want to change prices of some curtains',
  },
  {
    label: 'Conversational: Velvet Stock?',
    fault: 'none',
    text: 'How many meters of velvet curtains do we have left?',
  },
  {
    label: 'Conversational: M-Pesa Today?',
    fault: 'none',
    text: 'How much M-Pesa did we make today?',
  },
  {
    label: 'Conversational: Waybill Dispatch',
    fault: 'none',
    text: 'Which orders need cargo dispatch?',
  },
  {
    label: 'Variation: @ 1800/m + 2 Pics',
    fault: 'none',
    text: 'Turkish velvet curtains 60 rolls @ 1800/m new stock, installation example pics are above',
    images: SAMPLE_VELVET_MEDIA,
  },
  {
    label: 'Swahili / Sheng Voice Note',
    fault: 'none',
    text: 'Hii ni Turkish velvet olive TRK-209, retail elfu mbili, wholesale 1100, rolls thelathini, blackout 100%',
  },
  {
    label: '4s AI Timeout Fallback',
    fault: 'timeout',
    text: 'I want to adjust prices on some velvet fabrics',
  },
];

export function AdminCockpit({
  mode = 'owner',
  heroImageUrl,
  gallery = [],
  onSignOut,
  onNavigateTrack,
  onCatalogUpdated,
}: {
  mode?: 'owner' | 'staff';
  heroImageUrl?: string;
  gallery?: InstallationGalleryItem[];
  onSignOut?: () => Promise<void>;
  onNavigateTrack: (token: string) => void;
  onCatalogUpdated?: () => void;
}) {
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [tab, setTab] = useState<'overview' | 'leads' | 'orders' | 'whatsapp' | 'qa'>(
    mode === 'staff' ? 'leads' : 'overview'
  );
  const [showPulseModal, setShowPulseModal] = useState(false);

  // WhatsApp Admin Bot Simulator State
  const [senderPhone, setSenderPhone] = useState('+254722884100');
  const [botText, setBotText] = useState(BOT_PRESETS[0].text);
  const [botImages, setBotImages] = useState<UploadedWhatsAppMedia[]>(SAMPLE_VELVET_MEDIA);
  const [botFault, setBotFault] = useState<'none' | 'timeout' | 'malformed_json'>('none');
  const [botReply, setBotReply] = useState<AdminBotReply | null>(null);
  const [botTrace, setBotTrace] = useState<CatalogIngestTrace | null>(null);
  const [pendingDraft, setPendingDraft] = useState<{ text: string; images: UploadedWhatsAppMedia[] } | null>(null);
  const [chatHistory, setChatHistory] = useState<
    Array<{ id: string; sender: 'admin' | 'bot'; text: string; meta?: string }>
  >([]);
  const [followUpInput, setFollowUpInput] = useState('');
  const [botLoading, setBotLoading] = useState(false);
  const [editPriceInput, setEditPriceInput] = useState('');

  // Waybill & Price Override Form State
  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [busCompany, setBusCompany] = useState('Tahmeed Coach Cargo');
  const [destination, setDestination] = useState('Mombasa CBD');
  const [plateNumber, setPlateNumber] = useState('KDM 482Q');
  const [driverPhone, setDriverPhone] = useState('0722654321');
  const [waybillCode, setWaybillCode] = useState('THM-NBO-99104');
  const [overrideTotal, setOverrideTotal] = useState('');
  const [actionToast, setActionToast] = useState<string | null>(null);

  // QA Diagnostics
  const [qaResult, setQaResult] = useState<QaDiagnosticResponse | null>(null);
  const [qaRunning, setQaRunning] = useState(false);

  // Photo selector state
  const [selectedFabricPhotoId, setSelectedFabricPhotoId] = useState<string>('');
  const [selectedGalleryPhotoId, setSelectedGalleryPhotoId] = useState<string>('');

  const loadData = useCallback(async () => {
    const res = await authFetch('/api/admin/overview');
    if (!res.ok) return;
    const json = await res.json();
    setData(json);
    if (!selectedOrderId && json.orders?.length > 0) {
      setSelectedOrderId(json.orders[0].id);
    }
    if (!selectedFabricPhotoId && json.fabrics?.length > 0) {
      setSelectedFabricPhotoId(json.fabrics[0].id);
    }
  }, [selectedOrderId, selectedFabricPhotoId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const notify = (msg: string) => {
    setActionToast(msg);
    setTimeout(() => setActionToast(null), 3500);
  };

  const triggerSlaSweep = async () => {
    const res = await authFetch('/api/leads/sla-sweep', {
      method: 'POST',
      body: JSON.stringify({ forceBusinessHours: true }),
    });
    const d = await res.json();
    notify(`15-Min SLA Sweep completed: ${d.escalatedCount} lead(s) auto-reassigned.`);
    await loadData();
  };

  const downloadBackup = async () => {
    try {
      const res = await authFetch('/api/admin/backup-export');
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        notify(err.error || 'Owner role required to download backup.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `alnoor-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify('JSON backup downloaded.');
    } catch {
      notify('Could not export backup.');
    }
  };

  const handlePhotoFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const loaded = await Promise.all(
      Array.from(files).map(
        (file, idx) =>
          new Promise<UploadedWhatsAppMedia>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => {
              resolve({
                name: file.name,
                dataUrl: typeof reader.result === 'string' ? reader.result : undefined,
                roleHint: botImages.length + idx === 0 ? 'product' : 'installation',
              });
            };
            reader.readAsDataURL(file);
          })
      )
    );
    setBotImages((prev) => [...prev, ...loaded]);
  };

  const runBotCommand = async (overrideText?: string, resetThread = false) => {
    const textToSend = (overrideText ?? botText).trim();
    if (!textToSend) return;
    const isFollowUp = Boolean(overrideText);
    const isPriceCompletion = Boolean(overrideText && pendingDraft);
    const activeImages = isPriceCompletion ? pendingDraft!.images : isFollowUp ? [] : botImages;

    setBotLoading(true);
    try {
      const res = await authFetch('/api/whatsapp/admin-command', {
        method: 'POST',
        body: JSON.stringify({
          senderPhone,
          text: textToSend,
          images: activeImages,
          simulateFault: botFault,
          pendingDraftText: isPriceCompletion ? pendingDraft!.text : undefined,
        }),
      });
      const reply: AdminBotReply = await res.json();
      setBotReply(reply);
      setBotTrace(reply.catalogTrace ?? null);

      const userTurn = {
        id: `u-${Date.now()}`,
        sender: 'admin' as const,
        text: activeImages.length > 0 ? `${textToSend} [${activeImages.length} photo(s)]` : textToSend,
      };
      const botTurn = {
        id: `b-${Date.now() + 1}`,
        sender: 'bot' as const,
        text: reply.replyText,
        meta: `${reply.commandType} · ${reply.intentStage} (${Math.round(reply.intentConfidence * 100)}%)`,
      };
      setChatHistory((prev) => (resetThread ? [userTurn, botTurn] : [...prev.slice(-6), userTurn, botTurn]));
      if (isFollowUp) setFollowUpInput('');

      if (reply.catalogTrace?.whatsappConfirmationCard.statusLabel === 'BLOCKED_MISSING_PRICE') {
        setPendingDraft({ text: textToSend, images: activeImages });
        setEditPriceInput('1850');
      } else {
        setPendingDraft(null);
        if (reply.catalogTrace?.parsed?.retailPriceKes) {
          setEditPriceInput(String(reply.catalogTrace.parsed.retailPriceKes));
        }
      }
      await loadData();
      onCatalogUpdated?.();
    } finally {
      setBotLoading(false);
    }
  };

  const publishDraft = async (fabricId: string) => {
    await authFetch(`/api/fabrics/${fabricId}/publish`, {
      method: 'POST',
      body: JSON.stringify({ retailPriceKes: editPriceInput ? Number(editPriceInput) : undefined }),
    });
    notify('Draft confirmed and published live to customer storefront!');
    await loadData();
    onCatalogUpdated?.();
  };

  const runQaDiagnostics = async () => {
    setQaRunning(true);
    try {
      const res = await authFetch('/api/admin/qa-diagnostics', { method: 'POST' });
      const d = await res.json();
      setQaResult(d);
    } finally {
      setQaRunning(false);
    }
  };

  if (!data) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-12 space-y-4">
        <div className="h-32 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
        <div className="h-80 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
      </div>
    );
  }

  const maxRev = Math.max(...data.attribution.map((a) => a.verifiedRevenueKes), 1);
  const selectedOrder = data.orders.find((o) => o.id === selectedOrderId) ?? data.orders[0];

  return (
    <div className="bg-[var(--bg-alabaster)] min-h-screen">
      {/* Dark Espresso Executive Header */}
      <section className="bg-[var(--bg-espresso-dark)] text-[var(--ink-on-dark)] border-b border-[var(--border-dark-subtle)]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <p className="font-mono-code text-xs text-[var(--accent-brass)]">
                {mode === 'staff' ? 'SALESMAN SLA DESK · EASTLEIGH & KILIMANI' : 'OWNER REMOTE COMMAND COCKPIT'}
              </p>
              <h1 className="mt-1 font-serif-editorial text-3xl sm:text-4xl font-semibold">
                {mode === 'staff' ? 'Active Quote Ledger & SLA Queue' : 'Al-Noor Atelier Operations & Attribution'}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowPulseModal(true)}
                className="px-4 py-2 rounded-lg text-xs font-semibold border border-[var(--accent-brass)] text-[var(--accent-brass)] hover:bg-[var(--accent-brass)]/10 cursor-pointer"
              >
                8:00 PM EAT Owner Pulse
              </button>
              <button
                type="button"
                onClick={loadData}
                className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--bg-espresso-card)] border border-[var(--border-dark-subtle)] hover:bg-white/10 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </button>
              {mode === 'owner' && (
                <button
                  type="button"
                  onClick={downloadBackup}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--bg-espresso-card)] border border-[var(--border-dark-subtle)] hover:bg-white/10 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Backup JSON
                </button>
              )}
              <button
                type="button"
                onClick={() => (onSignOut ? onSignOut() : logOut())}
                className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--bg-espresso-card)] border border-[var(--border-dark-subtle)] hover:bg-white/10 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>

          {/* Top KPI Row */}
          <div className="mt-7 grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl bg-[var(--bg-espresso-card)] border border-[var(--border-dark-subtle)] p-4">
              <span className="text-xs text-[var(--ink-on-dark-muted)] block">Verified M-Pesa Cashflow</span>
              <span className="mt-1 font-mono-code text-2xl font-bold tabular-nums text-emerald-400 block">
                {formatKes(data.kpis.todayMpesaKes)}
              </span>
            </div>
            <div className="rounded-xl bg-[var(--bg-espresso-card)] border border-[var(--border-dark-subtle)] p-4">
              <span className="text-xs text-[var(--ink-on-dark-muted)] block">Active Open Pipeline</span>
              <span className="mt-1 font-mono-code text-2xl font-bold tabular-nums text-[var(--ink-on-dark)] block">
                {formatKes(data.kpis.openPipelineKes)}
              </span>
            </div>
            <div className="rounded-xl bg-[var(--bg-espresso-card)] border border-[var(--border-dark-subtle)] p-4">
              <span className="text-xs text-[var(--ink-on-dark-muted)] block">15-Min Lead SLA Breaches</span>
              <span
                className={`mt-1 font-mono-code text-2xl font-bold tabular-nums block ${
                  data.kpis.slaBreachesCount > 0 ? 'text-red-400' : 'text-emerald-400'
                }`}
              >
                {data.kpis.slaBreachesCount}
              </span>
            </div>
            <div className="rounded-xl bg-[var(--bg-espresso-card)] border border-[var(--border-dark-subtle)] p-4">
              <span className="text-xs text-[var(--ink-on-dark-muted)] block">Low Roll Alerts (&lt;6.0m)</span>
              <span
                className={`mt-1 font-mono-code text-2xl font-bold tabular-nums block ${
                  data.kpis.lowStockCount > 0 ? 'text-amber-300' : 'text-emerald-400'
                }`}
              >
                {data.kpis.lowStockCount} Rolls
              </span>
            </div>
          </div>

          {/* Sub-Navigation Tabs */}
          <div className="mt-6 flex items-center gap-2 overflow-x-auto pb-1">
            {[
              { id: 'overview', label: 'Attribution & Rolls' },
              { id: 'leads', label: `Lead SLA Desk (${data.leads.length})` },
              { id: 'orders', label: `Orders, Override & Waybill (${data.orders.length})` },
              { id: 'whatsapp', label: 'WhatsApp Admin Bot' },
              { id: 'qa', label: 'System Health & QA Suite' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id as typeof tab)}
                className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tab === t.id
                    ? 'bg-[var(--accent-brass)] text-[#161412]'
                    : 'bg-[var(--bg-espresso-card)] text-[var(--ink-on-dark-muted)] hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {actionToast && (
          <div className="p-3.5 rounded-lg bg-[var(--cta-emerald)] text-white text-xs font-medium flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4" />
            {actionToast}
          </div>
        )}

        {/* TAB 1: Closed-Loop Marketing Attribution & Low-Stock Rolls */}
        {tab === 'overview' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6">
              <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                Closed-Loop Marketing ROI (Verified Shillings)
              </h2>
              <p className="text-xs text-[var(--ink-secondary)] mt-1">
                Tracks UTM source from first estimator click directly to paid M-Pesa & RTGS revenue.
              </p>

              <div className="mt-5 space-y-4">
                {data.attribution.map((row) => {
                  const pct = Math.round((row.verifiedRevenueKes / maxRev) * 100);
                  return (
                    <div key={row.channel} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[var(--ink-primary)]">
                          {row.label}{' '}
                          <span className="font-normal text-[var(--ink-muted)]">
                            ({row.leadsCount} active leads · {row.visitsBooked} visits · {row.paidOrders} paid)
                          </span>
                        </span>
                        <span className="font-mono-code font-bold tabular-nums text-[var(--cta-emerald)]">
                          {formatKes(row.verifiedRevenueKes)}
                        </span>
                      </div>
                      <div className="h-2.5 rounded-full bg-[var(--bg-stone-elevated)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[var(--cta-emerald)] transition-all duration-300"
                          style={{ width: `${Math.max(4, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 space-y-4">
              <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                Low-Stock Roll Alerts (&lt;6.0m)
              </h2>
              <div className="space-y-2.5">
                {data.rolls
                  .filter((r) => r.availableMeters - r.reservedMeters < 6.0)
                  .map((r) => {
                    const rem = Number((r.availableMeters - r.reservedMeters).toFixed(1));
                    return (
                      <div
                        key={r.id}
                        className="p-3.5 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--status-amber)]/40 flex items-center justify-between text-xs"
                      >
                        <div>
                          <span className="font-mono-code font-bold text-[var(--ink-primary)]">{r.rollCode}</span>
                          <span className="text-[var(--ink-muted)] ml-2">{r.dyeLot}</span>
                        </div>
                        <span className="font-mono-code font-semibold text-[var(--status-amber)] inline-flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          {rem}m unreserved
                        </span>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: Centralized Lead Ledger & 15-Min SLA Audit */}
        {tab === 'leads' && (
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] overflow-hidden">
            <div className="p-5 border-b border-[var(--border-hairline)] bg-[var(--bg-linen)] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-serif-editorial text-2xl font-semibold">Centralized Lead Ledger & Anti-Theft SLA</h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Unclaimed quotes older than 15 minutes during 08:00–20:00 EAT auto-reassign and alert the Owner.
                </p>
              </div>
              <button
                type="button"
                onClick={triggerSlaSweep}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--status-crimson)] text-white hover:opacity-90 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Clock className="w-3.5 h-3.5" />
                Trigger 15m SLA Sweep
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-linen)] border-b border-[var(--border-hairline)] text-[var(--ink-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Lead & Age</th>
                    <th className="px-4 py-3 font-semibold">Client & Estate</th>
                    <th className="px-4 py-3 font-semibold">Channel / Intent</th>
                    <th className="px-4 py-3 font-semibold">Est. Range</th>
                    <th className="px-4 py-3 font-semibold">Assigned Staff</th>
                    <th className="px-4 py-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {data.leads.map((lead) => {
                    const ageMin = Math.max(1, Math.round((Date.now() - new Date(lead.createdAt).getTime()) / 60_000));
                    const breached = (lead.status === 'new' && ageMin >= 15) || Boolean(lead.slaEscalatedAt);
                    const assignee = data.users.find((u) => u.id === lead.assignedTo);
                    const salesmen = data.users.filter((u) => u.role === 'salesman' || u.role === 'owner');

                    return (
                      <tr key={lead.id} className="hover:bg-[var(--bg-linen)]/60">
                        <td className="px-4 py-3">
                          <span className="font-mono-code font-bold block">{lead.leadCode}</span>
                          <span
                            className={`text-[11px] font-mono-code ${
                              breached ? 'text-[var(--status-crimson)] font-bold' : 'text-[var(--ink-muted)]'
                            }`}
                          >
                            {ageMin}m ago {breached ? '· SLA ALERT' : ''}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-semibold block">{lead.customerName}</span>
                          <span className="text-[var(--ink-secondary)]">
                            {lead.estate} · +{lead.customerPhone}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-mono-code uppercase text-[11px] font-semibold">
                            {lead.sourceChannel}
                          </span>{' '}
                          ·{' '}
                          <span
                            className={
                              lead.intentScore === 'high_ticket'
                                ? 'text-[var(--accent-brass-hover)] font-semibold'
                                : 'text-[var(--ink-secondary)]'
                            }
                          >
                            {lead.intentScore}
                          </span>
                          <span className="block text-[11px] text-[var(--ink-muted)]">{lead.status}</span>
                        </td>
                        <td className="px-4 py-3 font-mono-code tabular-nums font-semibold">
                          {formatKes(lead.estMinKes)}–{lead.estMaxKes.toLocaleString()}
                        </td>
                        <td className="px-4 py-3">
                          <select
                            value={lead.assignedTo ?? ''}
                            onChange={async (e) => {
                              await authFetch(`/api/leads/${lead.id}/reassign`, {
                                method: 'PATCH',
                                body: JSON.stringify({ userId: e.target.value }),
                              });
                              notify(`Reassigned ${lead.leadCode}.`);
                              await loadData();
                            }}
                            className="px-2 py-1.5 rounded bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-xs"
                          >
                            {salesmen.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.fullName} ({s.role})
                              </option>
                            ))}
                          </select>
                          {assignee && lead.slaEscalatedAt && (
                            <span className="block text-[10px] text-[var(--status-amber)] mt-0.5">
                              Auto-escalated to {assignee.fullName}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {lead.status === 'new' && (
                            <button
                              type="button"
                              onClick={async () => {
                                await authFetch(`/api/leads/${lead.id}/claim`, { method: 'PATCH' });
                                notify(`Claimed ${lead.leadCode}. SLA timer stopped.`);
                                await loadData();
                              }}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white cursor-pointer"
                            >
                              Claim Lead
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: Orders, B2B Price Override & Cargo Waybill Desk */}
        {tab === 'orders' && selectedOrder && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 space-y-3">
              {data.orders.map((ord) => (
                <div
                  key={ord.id}
                  onClick={() => {
                    setSelectedOrderId(ord.id);
                    setOverrideTotal(String(ord.totalAgreedKes));
                  }}
                  className={`p-4 rounded-xl border cursor-pointer transition-colors ${
                    selectedOrder.id === ord.id
                      ? 'bg-[var(--bg-linen)] border-[var(--accent-brass)]'
                      : 'bg-[var(--bg-alabaster)] border-[var(--border-hairline)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-mono-code text-xs font-bold text-[var(--ink-primary)]">
                        {ord.orderCode} · {ord.orderType.toUpperCase()} · {ord.status.toUpperCase()}
                      </span>
                      <p className="text-sm font-semibold mt-0.5">{ord.customerName}</p>
                      <p className="text-xs text-[var(--ink-secondary)]">{ord.estateOrTown}</p>
                    </div>
                    <div className="text-right">
                      <span className="font-mono-code text-sm font-bold tabular-nums block">
                        {formatKes(ord.totalAgreedKes)}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onNavigateTrack(ord.trackingToken);
                        }}
                        className="text-xs font-semibold text-[var(--cta-emerald)] underline mt-1 cursor-pointer"
                      >
                        Open /track/{ord.trackingToken}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="lg:col-span-5 space-y-5">
              {/* Price Override Card */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-3">
                <h3 className="font-serif-editorial text-xl font-semibold">
                  Owner Price Override ({selectedOrder.orderCode})
                </h3>
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={overrideTotal || selectedOrder.totalAgreedKes}
                    onChange={(e) => setOverrideTotal(e.target.value)}
                    className="flex-1 px-3 py-2 text-sm font-mono-code rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      await authFetch('/api/wholesale/override', {
                        method: 'PATCH',
                        body: JSON.stringify({
                          orderId: selectedOrder.id,
                          newTotalKes: Number(overrideTotal || selectedOrder.totalAgreedKes),
                          note: 'Owner negotiated adjustment',
                        }),
                      });
                      notify(`Adjusted total for ${selectedOrder.orderCode}.`);
                      await loadData();
                    }}
                    className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-white cursor-pointer"
                  >
                    Approve Price
                  </button>
                </div>
              </div>

              {/* Cargo Bus Waybill Dispatch Stamp */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-3">
                <div className="flex items-center gap-2 font-serif-editorial text-xl font-semibold">
                  <Truck className="w-5 h-5 text-[var(--cta-emerald)]" />
                  Stamp Cargo Bus Waybill ({selectedOrder.orderCode})
                </div>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <input
                    type="text"
                    value={busCompany}
                    onChange={(e) => setBusCompany(e.target.value)}
                    placeholder="Bus Company"
                    className="px-3 py-2 rounded bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                  />
                  <input
                    type="text"
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                    placeholder="Destination"
                    className="px-3 py-2 rounded bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                  />
                  <input
                    type="text"
                    value={plateNumber}
                    onChange={(e) => setPlateNumber(e.target.value)}
                    placeholder="Plate e.g. KDM 482Q"
                    className="px-3 py-2 rounded font-mono-code bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                  />
                  <input
                    type="text"
                    value={driverPhone}
                    onChange={(e) => setDriverPhone(e.target.value)}
                    placeholder="Driver Phone"
                    className="px-3 py-2 rounded font-mono-code bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                  />
                </div>
                <input
                  type="text"
                  value={waybillCode}
                  onChange={(e) => setWaybillCode(e.target.value)}
                  placeholder="Waybill Receipt Number"
                  className="w-full px-3 py-2 text-xs font-mono-code rounded bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const res = await authFetch('/api/orders/waybill', {
                      method: 'POST',
                      body: JSON.stringify({
                        orderId: selectedOrder.id,
                        busCompany,
                        destination,
                        plateNumber,
                        driverPhone,
                        waybillCode,
                      }),
                    });
                    if (res.ok) {
                      notify(`Waybill ${waybillCode} stamped & WhatsApp/SMS dispatched to ${selectedOrder.customerName}!`);
                      await loadData();
                    }
                  }}
                  className="w-full py-2.5 px-4 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] cursor-pointer"
                >
                  Attach Waybill & Push WhatsApp + SMS Alert
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: WhatsApp Admin Command & Multi-Photo Catalog Bot */}
        {tab === 'whatsapp' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bot className="w-5 h-5 text-[var(--cta-emerald)]" />
                  <h2 className="font-serif-editorial text-2xl font-semibold">
                    WhatsApp Admin &amp; Catalog Bot
                  </h2>
                </div>
                <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                  Webhook: /api/whatsapp/webhook
                </span>
              </div>
              <p className="text-xs text-[var(--ink-secondary)]">
                Node.js + Meta Cloud API router with bounded Gemini AI (4s timeout) + Swahili/English regex fallback. Attach 2+ photos and send natural stock captions or commands (<span className="font-mono-code">pulse</span>, <span className="font-mono-code">stock</span>, <span className="font-mono-code">update</span>, <span className="font-mono-code">dispatch</span>).
              </p>

              {/* Authorized SIM selector */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] px-3 py-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
                  <ShieldCheck className="w-4 h-4 text-[var(--cta-emerald)]" />
                  Sender WhatsApp SIM
                </span>
                <select
                  value={senderPhone}
                  onChange={(e) => setSenderPhone(e.target.value)}
                  className="font-mono-code text-xs bg-transparent focus:outline-none cursor-pointer"
                >
                  <option value="+254722884100">+254722884100 (Abdi Noor · Owner)</option>
                  <option value="+254711223344">+254711223344 (Hassan Ali · Salesman)</option>
                  <option value="+254799000111">+254799000111 (Unauthorized Test SIM)</option>
                </select>
              </div>

              {/* Presets */}
              <div className="flex flex-wrap gap-1.5">
                {BOT_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setBotText(p.text);
                      setBotFault(p.fault);
                      setBotImages(p.images ?? []);
                      setPendingDraft(null);
                    }}
                    className="px-2.5 py-1.5 rounded text-[11px] font-medium bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] hover:border-[var(--accent-brass)] cursor-pointer"
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {/* Multi-image uploader + attached photo preview */}
              <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-alabaster)] p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--ink-primary)]">
                    Attached WhatsApp Photos ({botImages.length})
                  </span>
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-semibold bg-[var(--bg-linen)] border border-[var(--border-hairline)] hover:border-[var(--accent-brass)] cursor-pointer">
                    <ImagePlus className="w-3.5 h-3.5 text-[var(--cta-emerald)]" />
                    Upload Photos
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      className="sr-only"
                      onChange={(e) => handlePhotoFiles(e.target.files)}
                    />
                  </label>
                </div>

                {botImages.length === 0 ? (
                  <p className="text-[11px] text-[var(--ink-muted)]">
                    No photos attached. Upload 2+ photos (Pic 1 routes to Fabric Swatch, Pic 2+ routes to Nairobi Lookbook).
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5">
                    {botImages.map((img, idx) => (
                      <div
                        key={`${img.name}-${idx}`}
                        className="relative rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-linen)] overflow-hidden"
                      >
                        {img.dataUrl && (
                          <img
                            src={img.dataUrl}
                            alt={img.name}
                            referrerPolicy="no-referrer"
                            className="w-full h-24 object-cover"
                          />
                        )}
                        <div className="px-2 py-1.5 flex items-center justify-between gap-1 text-[10px]">
                          <span className="font-mono-code truncate text-[var(--ink-primary)]">
                            {idx === 0 ? 'Pic 1: Product Swatch' : `Pic ${idx + 1}: Installation`}
                          </span>
                          <button
                            type="button"
                            onClick={() => setBotImages((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label={`Remove ${img.name}`}
                            className="text-[var(--ink-muted)] hover:text-[var(--status-crimson)] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <textarea
                rows={3}
                value={botText}
                onChange={(e) => setBotText(e.target.value)}
                placeholder="Type WhatsApp caption or command..."
                className="w-full p-3 text-sm rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
              />

              <div className="flex items-center justify-between gap-3">
                <select
                  value={botFault}
                  onChange={(e) => setBotFault(e.target.value as typeof botFault)}
                  className="px-3 py-2 text-xs rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                >
                  <option value="none">Fault Mode: Normal Pipeline</option>
                  <option value="timeout">Fault Test: Simulate 4s Timeout</option>
                  <option value="malformed_json">Fault Test: Malformed LLM JSON</option>
                </select>
                <button
                  type="button"
                  disabled={botLoading}
                  onClick={() => runBotCommand(undefined, true)}
                  className="px-5 py-2.5 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  {botLoading ? 'Processing...' : 'Send WhatsApp Message'}
                </button>
              </div>
            </div>

            <div className="lg:col-span-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-serif-editorial text-2xl font-semibold">Conversational Thread &amp; Intent Trace</h3>
                {chatHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={() => runBotCommand('cancel', true)}
                    className="text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] underline cursor-pointer"
                  >
                    Reset Thread
                  </button>
                )}
              </div>
              {!botReply ? (
                <p className="text-xs text-[var(--ink-muted)] py-10 text-center">
                  Click &ldquo;Send WhatsApp Message&rdquo; to test natural intent detection (price updates, stock checks, 2-photo additions, M-Pesa pulse) and multi-turn replies.
                </p>
              ) : (
                <div className="space-y-4">
                  {/* Command & Intent summary header */}
                  <div className="grid grid-cols-3 gap-2 text-xs bg-[var(--bg-linen)] p-3 rounded-lg border border-[var(--border-hairline)]">
                    <div>
                      <span className="text-[var(--ink-muted)] block">Auth &amp; Intent</span>
                      <span className="font-mono-code font-semibold">
                        {botReply.authorized ? botReply.commandType : 'DENIED'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[var(--ink-muted)] block">Intent Engine</span>
                      <span className="font-mono-code font-semibold">
                        {botReply.intentStage} ({Math.round(botReply.intentConfidence * 100)}%)
                      </span>
                    </div>
                    <div>
                      <span className="text-[var(--ink-muted)] block">Session / Stock</span>
                      <span className="font-mono-code font-semibold tabular-nums">
                        {botTrace
                          ? `${botTrace.rollsCreated} rolls · ${botTrace.savedInstallation ? 'Lookbook ✓' : 'Draft/Swatch'}`
                          : botReply.awaitingFollowUp
                            ? 'Awaiting Reply'
                            : 'Completed'}
                      </span>
                    </div>
                  </div>

                  {botTrace?.llmError && (
                    <p className="text-xs text-[var(--status-amber)] bg-[var(--status-amber-bg)] p-2.5 rounded-lg">
                      {botTrace.llmError}
                    </p>
                  )}

                  {/* Multi-turn WhatsApp Conversation History */}
                  <div className="max-h-72 overflow-y-auto space-y-2.5 pr-1">
                    {chatHistory.map((msg) => (
                      <div
                        key={msg.id}
                        className={`rounded-xl p-3 text-xs ${
                          msg.sender === 'admin'
                            ? 'ml-8 bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-[var(--ink-primary)]'
                            : botReply.authorized
                              ? 'mr-6 border border-[var(--cta-emerald)] bg-[#E7F3EC] text-[var(--ink-primary)]'
                              : 'mr-6 border border-[var(--status-crimson)] bg-[var(--status-crimson-bg)] text-[var(--ink-primary)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="font-semibold inline-flex items-center gap-1 text-[11px] text-[var(--ink-secondary)]">
                            {msg.sender === 'bot' && <MessageSquare className="w-3.5 h-3.5 text-[var(--cta-emerald)]" />}
                            {msg.sender === 'admin' ? 'Admin (WhatsApp)' : 'Al-Noor Bot'}
                          </span>
                          {msg.meta && (
                            <span className="font-mono-code text-[10px] text-[var(--ink-muted)]">{msg.meta}</span>
                          )}
                        </div>
                        <pre className="font-sans whitespace-pre-wrap leading-relaxed">{msg.text}</pre>
                      </div>
                    ))}
                  </div>

                  {/* Quick-Reply Chips + Multi-Turn Conversational Reply Bar */}
                  <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-linen)] p-3 space-y-2.5 text-xs">
                    {botReply.quickReplies && botReply.quickReplies.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-[var(--ink-muted)] mr-1">Quick replies:</span>
                        {botReply.quickReplies.map((qr) => (
                          <button
                            key={qr}
                            type="button"
                            disabled={botLoading}
                            onClick={() => runBotCommand(qr)}
                            className="px-2.5 py-1 rounded bg-white border border-[var(--border-hairline)] hover:border-[var(--cta-emerald)] font-mono-code text-[11px] cursor-pointer"
                          >
                            {qr}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={followUpInput}
                        onChange={(e) => setFollowUpInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && followUpInput.trim()) {
                            e.preventDefault();
                            runBotCommand(followUpInput);
                          }
                        }}
                        placeholder={
                          botReply.awaitingFollowUp
                            ? 'Reply naturally in conversation (e.g. "1 to 2150", "1850", "TRK-104 1950")...'
                            : 'Continue chatting (e.g. "how much sheer stock?", "change TRK-104 to 2000")...'
                        }
                        className="flex-1 px-3 py-2 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none text-xs"
                      />
                      <button
                        type="button"
                        disabled={botLoading || !followUpInput.trim()}
                        onClick={() => runBotCommand(followUpInput)}
                        className="px-4 py-2 rounded-lg bg-[var(--cta-emerald)] text-white font-semibold text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />
                        Reply
                      </button>
                    </div>
                  </div>

                  {/* Catalog trace details card when an item was added */}
                  {botTrace && (
                    <div className="rounded-xl border border-[var(--cta-emerald)] bg-[#E7F3EC] p-3.5 space-y-2.5 text-xs">
                      <div className="font-semibold text-[var(--cta-emerald)]">
                        {botTrace.whatsappConfirmationCard.title}
                      </div>
                      {botTrace.whatsappConfirmationCard.statusLabel === 'BLOCKED_MISSING_PRICE' && pendingDraft && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <input
                            type="number"
                            value={editPriceInput}
                            onChange={(e) => setEditPriceInput(e.target.value)}
                            placeholder="KES/m e.g. 1850"
                            className="w-32 px-2.5 py-1.5 rounded bg-white border border-[var(--border-strong)] font-mono-code"
                          />
                          <button
                            type="button"
                            disabled={botLoading || !editPriceInput}
                            onClick={() => runBotCommand(editPriceInput)}
                            className="px-3.5 py-1.5 rounded bg-[var(--cta-emerald)] text-white font-semibold cursor-pointer"
                          >
                            Reply &ldquo;{editPriceInput}&rdquo; &amp; Publish
                          </button>
                        </div>
                      )}

                    {/* Draft Confirmation Publish when savedFabric exists but isn't live yet */}
                    {botTrace?.savedFabric && !botTrace.savedFabric.isPublished && (
                      <div className="pt-2 flex flex-wrap items-center gap-2">
                        <input
                          type="number"
                          value={editPriceInput}
                          onChange={(e) => setEditPriceInput(e.target.value)}
                          placeholder="KES Price"
                          className="w-28 px-2.5 py-1.5 rounded bg-white border border-[var(--border-strong)] font-mono-code"
                        />
                        <button
                          type="button"
                          onClick={() => publishDraft(botTrace.savedFabric!.id)}
                          className="px-3 py-1.5 rounded bg-[var(--cta-emerald)] text-white font-semibold cursor-pointer"
                        >
                          Publish Now
                        </button>
                      </div>
                    )}

                    {/* Confirmation preview of routed assets */}
                    {botTrace?.savedFabric && (
                      <div className="pt-2 border-t border-[var(--cta-emerald)]/25 grid grid-cols-2 gap-2 text-[11px]">
                        <div className="p-2 rounded bg-white/80">
                          <span className="font-semibold block text-[var(--ink-primary)]">Storefront Fabric Saved</span>
                          <span className="font-mono-code text-[var(--ink-secondary)]">
                            {botTrace.savedFabric.sku} · {botTrace.rollsCreated} rolls ({botTrace.rollsCreated * 30}m)
                          </span>
                        </div>
                        <div className="p-2 rounded bg-white/80">
                          <span className="font-semibold block text-[var(--ink-primary)]">Lookbook Gallery</span>
                          <span className="font-mono-code text-[var(--ink-secondary)]">
                            {botTrace.savedInstallation
                              ? `Added: ${botTrace.savedInstallation.title}`
                              : 'No installation photo tagged'}
                          </span>
                        </div>
                      </div>
                    )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Real Photos (Cloudinary) Uploader Section */}
            <div className="lg:col-span-12 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 space-y-4">
              <div>
                <h3 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                  Real Photos (Cloudinary)
                </h3>
                <p className="text-xs text-[var(--ink-secondary)] mt-1">
                  Upload real client &amp; showroom photos from your phone or paste an https:// link. Cloudinary automatically serves lightweight WebP/AVIF copies for Kenyan mobile data.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <PhotoUploadControl
                  targetType="hero"
                  currentUrl={heroImageUrl}
                  label="Storefront Hero Photo"
                  onUploaded={() => {
                    notify('Storefront hero photo updated.');
                    onCatalogUpdated?.();
                  }}
                />

                <div className="space-y-2">
                  <select
                    value={selectedFabricPhotoId || data.fabrics[0]?.id || ''}
                    onChange={(e) => setSelectedFabricPhotoId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg text-xs bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                  >
                    {data.fabrics.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.sku} — {f.name}
                      </option>
                    ))}
                  </select>
                  {(() => {
                    const activeFab = data.fabrics.find((f) => f.id === (selectedFabricPhotoId || data.fabrics[0]?.id));
                    return activeFab ? (
                      <PhotoUploadControl
                        targetType="fabric"
                        targetId={activeFab.id}
                        currentUrl={activeFab.media.uploadedPhotoUrl}
                        label={`Fabric Photo (${activeFab.sku})`}
                        onUploaded={() => {
                          notify(`Updated photo for ${activeFab.sku}.`);
                          loadData();
                          onCatalogUpdated?.();
                        }}
                      />
                    ) : null;
                  })()}
                </div>

                <div className="space-y-2">
                  {gallery.length > 0 ? (
                    <>
                      <select
                        value={selectedGalleryPhotoId || gallery[0]?.id || ''}
                        onChange={(e) => setSelectedGalleryPhotoId(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg text-xs bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                      >
                        {gallery.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.estate} — {g.title}
                          </option>
                        ))}
                      </select>
                      {(() => {
                        const activeGal = gallery.find((g) => g.id === (selectedGalleryPhotoId || gallery[0]?.id));
                        return activeGal ? (
                          <PhotoUploadControl
                            targetType="lookbook"
                            targetId={activeGal.id}
                            currentUrl={activeGal.uploadedImageUrl}
                            label={`Lookbook Photo (${activeGal.estate})`}
                            onUploaded={() => {
                              notify(`Updated lookbook photo for ${activeGal.estate}.`);
                              onCatalogUpdated?.();
                            }}
                          />
                        ) : null;
                      })()}
                    </>
                  ) : (
                    <div className="rounded-lg border border-dashed border-[var(--border-hairline)] p-4 text-xs text-[var(--ink-muted)]">
                      No lookbook entries yet. Upload 2+ photos via the WhatsApp Bot above to create one.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: Live System Health & QA Integrity Diagnostics */}
        {tab === 'qa' && (
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="font-serif-editorial text-2xl font-semibold">
                  System Health & Live QA Integrity Suite
                </h2>
                <p className="text-xs text-[var(--ink-secondary)] mt-1">
                  Executes live backend assertions for 280cm/140cm math, 10x concurrent roll locking, 5x Daraja webhook replay idempotency, and AI fallback.
                </p>
              </div>
              <button
                type="button"
                disabled={qaRunning}
                onClick={runQaDiagnostics}
                className="px-5 py-2.5 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center gap-2 cursor-pointer"
              >
                <FlaskConical className="w-4 h-4" />
                {qaRunning ? 'Running Integrity Suite...' : 'Run Live Integrity Checks'}
              </button>
            </div>

            {qaResult && (
              <div className="space-y-3">
                <div className="p-3.5 rounded-lg bg-[var(--cta-emerald-soft)] border border-[var(--cta-emerald)] text-xs font-semibold text-[var(--cta-emerald)]">
                  {qaResult.allPassed
                    ? `All ${qaResult.checks.length} critical system invariants PASSED at ${new Date(qaResult.ranAt).toLocaleTimeString()}`
                    : 'One or more checks failed'}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {qaResult.checks.map((c) => (
                    <div
                      key={c.name}
                      className="p-4 rounded-xl bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">{c.category}</span>
                        <span
                          className={`text-xs font-semibold ${
                            c.passed ? 'text-[var(--cta-emerald)]' : 'text-[var(--status-crimson)]'
                          }`}
                        >
                          {c.passed ? 'PASS' : 'FAIL'} · {c.durationMs}ms
                        </span>
                      </div>
                      <p className="text-sm font-semibold text-[var(--ink-primary)]">{c.name}</p>
                      <p className="text-xs text-[var(--ink-secondary)] font-mono-code">{c.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 8:00 PM EAT Daily Owner Pulse Digest Modal */}
      {showPulseModal && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl bg-[var(--bg-alabaster)] border border-[var(--border-strong)] p-6 space-y-4 shadow-2xl">
            <h3 className="font-serif-editorial text-2xl font-semibold">8:00 PM EAT Owner WhatsApp Pulse</h3>
            <pre className="p-4 rounded-lg bg-[#161412] text-[#F7F4EF] text-xs font-mono-code whitespace-pre-wrap leading-relaxed">
              {data.pulseDigest.whatsappDigestText}
            </pre>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowPulseModal(false)}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-white cursor-pointer"
              >
                Close Digest
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
