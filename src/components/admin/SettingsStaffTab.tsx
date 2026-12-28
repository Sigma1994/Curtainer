import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Check, Copy, Link2, Sparkles, Trash2, UserPlus } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import type { ShopFeatureFlags } from '../../lib/db/types.ts';
import type { AdminShop, AdminStaffMember } from './adminConstants.ts';
import { AdminModal } from './AdminModal.tsx';
import { AppPagesGuide } from './AppPagesGuide.tsx';

interface SettingsStaffTabProps {
  shop?: AdminShop;
  staff: AdminStaffMember[];
  staffLoading: boolean;
  onShopUpdated: (shop: AdminShop) => void;
  onStaffUpdated: (staff: AdminStaffMember[]) => void;
  onNavigate?: (to: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

const FLAG_META: Array<{ key: keyof ShopFeatureFlags; label: string; desc: string }> = [
  { key: 'enableWhatsappAdminBot', label: 'Admin WhatsApp AI Bot', desc: 'Control measures, stages, prices, and payments via WhatsApp.' },
  { key: 'enableStaffDesk', label: 'Staff Sales & Service Desk (/staff)', desc: 'Generalist workspace for REP & OWNER team members: quotes, floor locks, and external fundi handoffs.' },
  { key: 'enableStaffLeadLogging', label: 'Require Follow-Up Logging', desc: 'Prompt reps to record next action dates and lost reasons.' },
  { key: 'enableDarajaStk', label: 'Live Daraja M-Pesa STK Push', desc: 'Enable automated STK prompt (off = manual Till/Paybill instructions).' },
  { key: 'enableWholesaleCredit', label: '14-Day B2B Trade Credit', desc: 'Allow approved wholesale dealers to buy on credit (OWNER approval required).' },
  { key: 'enableExecutiveVault', label: 'Executive Vault (/executive)', desc: 'Enable advanced analytics and setup guide vault.' },
];

export function SettingsStaffTab({
  shop,
  staff,
  staffLoading,
  onShopUpdated,
  onStaffUpdated,
  onNavigate,
  onNotify,
}: SettingsStaffTabProps) {
  const [name, setName] = useState(shop?.name ?? '');
  const [mpesaShortcode, setMpesaShortcode] = useState(shop?.mpesaShortcode ?? '');
  const [whatsappNumber, setWhatsappNumber] = useState(shop?.whatsappOfficialNumber ?? '');
  const [visitFeeKes, setVisitFeeKes] = useState(String(shop?.visitFeeKes ?? 1000));
  const [adminSims, setAdminSims] = useState((shop?.adminWhatsappPhones ?? []).join(', '));
  const [savingDetails, setSavingDetails] = useState(false);
  const [savingFlag, setSavingFlag] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<'rep' | 'owner'>('rep');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState<AdminStaffMember | null>(null);
  const [revoking, setRevoking] = useState(false);

  const [wabaId, setWabaId] = useState('');
  const [subscribingWaba, setSubscribingWaba] = useState(false);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagFilter, setDiagFilter] = useState<'actionable' | 'all' | 'statuses'>('actionable');
  const [copiedWebhookUrl, setCopiedWebhookUrl] = useState(false);
  const [diagData, setDiagData] = useState<{
    configured: boolean;
    hasVerifyToken?: boolean;
    hasAppSecret?: boolean;
    cloudinaryConfigured?: boolean;
    postgresConfigured?: boolean;
    adminPhoneCount?: number;
    callbackUrlHint?: string;
    phoneNumberId: string | null;
    wabaId?: string | null;
    subscribedApps?: unknown[] | null;
    subscribedAppsError?: string | null;
    phoneStatus?: {
      display_phone_number?: string;
      status?: string;
      webhook_configuration?: { whatsapp_business_account?: string; phone_number?: string };
    } | null;
    phoneError?: string | null;
    recentEvents: Array<{
      id?: string;
      at: string;
      type: string;
      ok: boolean;
      reason?: string;
      errorCode?: string | number;
      errorDetails?: string;
      msgType?: string;
      hasImage?: boolean;
      senderLast4?: string;
      msgIdLast8?: string;
      commandType?: string;
      authorized?: boolean;
      mediaDownloadError?: string;
      cloudinaryOk?: boolean;
      cloudinaryError?: string;
      outboundOk?: boolean;
      outboundError?: string;
    }>;
  } | null>(null);
  const [aiLogsBusy, setAiLogsBusy] = useState(false);
  const [aiLogs, setAiLogs] = useState<Array<{
    id?: number;
    feature: string;
    model: string;
    latencyMs: number;
    fallbackUsed: boolean;
    ok: boolean;
    errorSummary?: string;
    createdAt: string;
  }> | null>(null);

  useEffect(() => {
    if (!shop) return;
    setName(shop.name);
    setMpesaShortcode(shop.mpesaShortcode);
    setWhatsappNumber(shop.whatsappOfficialNumber);
    setVisitFeeKes(String(shop.visitFeeKes));
    setAdminSims((shop.adminWhatsappPhones ?? []).join(', '));
  }, [shop]);

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingDetails(true);
    try {
      const res = await authFetch('/api/shop/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          name,
          mpesaShortcode,
          whatsappOfficialNumber: whatsappNumber,
          visitFeeKes: Number(visitFeeKes),
          adminWhatsappPhones: adminSims,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save shop details.');
      onShopUpdated(data.shop);
      onNotify('Shop details saved.');
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setSavingDetails(false);
    }
  };

  // Toggle ONLY the single feature flag so adminWhatsappPhones and other fields are never touched
  const handleToggleFlag = async (key: keyof ShopFeatureFlags) => {
    if (!shop || savingFlag) return;
    const nextVal = !shop.featureFlags[key];
    setSavingFlag(key);
    try {
      const res = await authFetch('/api/shop/settings', {
        method: 'PATCH',
        body: JSON.stringify({ featureFlags: { [key]: nextVal } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update setting.');
      onShopUpdated(data.shop);
      onNotify(`${FLAG_META.find((f) => f.key === key)?.label ?? key} ${nextVal ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setSavingFlag(null);
    }
  };

  const handleInviteStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteBusy(true);
    try {
      const res = await authFetch('/api/admin/staff', {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail, fullName: inviteName, role: inviteRole }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not add team member.');
      onStaffUpdated(data.staff);
      setInviteEmail('');
      setInviteName('');
      onNotify(`Approved ${inviteEmail} as ${inviteRole}.`);
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setInviteBusy(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!confirmRevoke) return;
    setRevoking(true);
    try {
      const res = await authFetch(`/api/admin/staff/${confirmRevoke.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not revoke access.');
      onStaffUpdated(data.staff);
      onNotify(`Revoked access for ${confirmRevoke.email}.`);
      setConfirmRevoke(null);
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setRevoking(false);
    }
  };

  const handleCheckWebhookDiag = useCallback(async (silent = false) => {
    setDiagBusy(true);
    try {
      const res = await authFetch('/api/admin/whatsapp/diagnostics');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load WhatsApp diagnostics.');
      setDiagData(data);
      if (data.wabaId && !wabaId) setWabaId(String(data.wabaId));
    } catch (err) {
      if (!silent) onNotify((err as Error).message, true);
    } finally {
      setDiagBusy(false);
    }
  }, [onNotify, wabaId]);

  useEffect(() => {
    void handleCheckWebhookDiag(true);
    // Run once on tab mount so owner immediately sees persisted webhook history
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCheckAiLogs = async () => {
    setAiLogsBusy(true);
    try {
      const res = await authFetch('/api/admin/telemetry');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load AI logs.');
      setAiLogs(Array.isArray(data.logs) ? data.logs : []);
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setAiLogsBusy(false);
    }
  };

  const handleSubscribeWaba = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubscribingWaba(true);
    try {
      const res = await authFetch('/api/admin/whatsapp/subscribe-waba', {
        method: 'POST',
        body: JSON.stringify({ wabaId: wabaId.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not subscribe WABA.');
      onNotify(`Subscribed Messaging Account ${data.wabaId} to receive WhatsApp messages.`);
      await handleCheckWebhookDiag();
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setSubscribingWaba(false);
    }
  };

  return (
    <div role="tabpanel" aria-label="Settings and Team" className="space-y-6">
      {/* Shop Details Form */}
      <form onSubmit={handleSaveDetails} className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-4">
        <div>
          <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">Shop Details</h2>
          <p className="text-xs text-[var(--ink-muted)]">Saved separately from optional add-on switches.</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <label className="text-xs font-medium text-[var(--ink-secondary)]">
            Shop Name
            <input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] text-sm" />
          </label>
          <label className="text-xs font-medium text-[var(--ink-secondary)]">
            M-Pesa Paybill / Till
            <input value={mpesaShortcode} onChange={(e) => setMpesaShortcode(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] text-sm font-mono-code" />
          </label>
          <label className="text-xs font-medium text-[var(--ink-secondary)]">
            Official WhatsApp Number
            <input value={whatsappNumber} onChange={(e) => setWhatsappNumber(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] text-sm font-mono-code" />
          </label>
          <label className="text-xs font-medium text-[var(--ink-secondary)]">
            Home Visit Fee (KES)
            <input type="number" min={0} max={20000} value={visitFeeKes} onChange={(e) => setVisitFeeKes(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] text-sm tabular-nums" />
          </label>
        </div>
        <label className="block text-xs font-medium text-[var(--ink-secondary)]">
          Authorized Admin WhatsApp SIMs (comma-separated)
          <input
            value={adminSims}
            onChange={(e) => setAdminSims(e.target.value)}
            placeholder="254722884100, 254711223344"
            className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] text-sm font-mono-code"
          />
        </label>
        <button type="submit" disabled={savingDetails} className="min-h-[44px] sm:min-h-[38px] px-5 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] disabled:opacity-50 cursor-pointer">
          {savingDetails ? 'Saving...' : 'Save Shop Details'}
        </button>
      </form>

      {/* Optional Add-Ons (Independent single-flag PATCH) */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-3">
        <h3 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">Optional Add-Ons</h3>
        <div className="divide-y divide-[var(--border-hairline)]">
          {FLAG_META.map((item) => {
            const checked = Boolean(shop?.featureFlags?.[item.key]);
            const busy = savingFlag === item.key;
            return (
              <div key={item.key} className="py-3 flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-semibold text-[var(--ink-primary)]">{item.label}</p>
                  <p className="text-xs text-[var(--ink-muted)]">{item.desc}</p>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  <span
                    className={`text-xs font-semibold tabular-nums w-7 text-right ${
                      checked ? 'text-[var(--cta-emerald)]' : 'text-[var(--ink-secondary)]'
                    }`}
                  >
                    {checked ? 'On' : 'Off'}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    aria-label={item.label}
                    disabled={busy || !shop}
                    onClick={() => handleToggleFlag(item.key)}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brass)] focus-visible:ring-offset-2 ${
                      checked
                        ? 'bg-[var(--cta-emerald)] border-[var(--cta-emerald)]'
                        : 'bg-[#78716C] border-[#57514B]'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm ring-1 ring-black/10 transition-transform ${
                        checked ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Meta WhatsApp Cloud API Link & Diagnostics */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">WhatsApp Cloud API Link</h3>
            <p className="text-xs text-[var(--ink-muted)]">
              Subscribe your Meta Messaging Account (WABA) so incoming phone messages reach this server.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCheckWebhookDiag(false)}
              disabled={diagBusy}
              className="min-h-[40px] sm:min-h-[34px] px-3.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Activity className="w-3.5 h-3.5 text-[var(--cta-emerald)]" />
              {diagBusy ? 'Checking...' : 'Refresh Webhook Activity'}
            </button>
            <button
              type="button"
              onClick={handleCheckAiLogs}
              disabled={aiLogsBusy}
              className="min-h-[40px] sm:min-h-[34px] px-3.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--cta-emerald)]" />
              {aiLogsBusy ? 'Loading...' : 'Check AI Logs'}
            </button>
          </div>
        </div>

        <form onSubmit={handleSubscribeWaba} className="flex flex-col sm:flex-row gap-2.5 sm:items-end">
          <label className="flex-1 text-xs font-medium text-[var(--ink-secondary)]">
            Messaging Account (WABA) ID
            <input
              value={wabaId}
              onChange={(e) => setWabaId(e.target.value)}
              placeholder="e.g. 1493162606265963"
              className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] text-sm font-mono-code"
            />
          </label>
          <button
            type="submit"
            disabled={subscribingWaba || !wabaId.trim()}
            className="min-h-[44px] sm:min-h-[38px] px-4 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer shrink-0"
          >
            <Link2 className="w-4 h-4" />
            {subscribingWaba ? 'Linking...' : 'Subscribe Account'}
          </button>
        </form>

        {diagData && (
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5 space-y-3 text-xs">
            <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[var(--ink-secondary)]">
              <span>
                Phone:{' '}
                <strong className="font-mono-code text-[var(--ink-primary)]">
                  {diagData.phoneStatus?.display_phone_number || diagData.phoneNumberId || 'Not set'}
                </strong>
              </span>
              <span>
                Meta Status:{' '}
                <strong className="text-[var(--ink-primary)]">
                  {diagData.phoneStatus?.status || (diagData.phoneError ? `Error: ${diagData.phoneError}` : 'Unknown')}
                </strong>
              </span>
              {diagData.wabaId && (
                <span>
                  WABA:{' '}
                  <strong className="font-mono-code text-[var(--ink-primary)]">{diagData.wabaId}</strong>
                  {Array.isArray(diagData.subscribedApps) && (
                    <span className={diagData.subscribedApps.length > 0 ? ' text-[var(--cta-emerald)] font-semibold' : ' text-[var(--status-crimson)] font-semibold'}>
                      {' '}({diagData.subscribedApps.length > 0 ? `${diagData.subscribedApps.length} subscribed` : 'NOT subscribed'})
                    </span>
                  )}
                </span>
              )}
              {diagData.phoneStatus?.webhook_configuration?.phone_number && (
                <span>
                  Override URL:{' '}
                  <strong className="font-mono-code text-[var(--status-amber)] break-all">
                    {diagData.phoneStatus.webhook_configuration.phone_number}
                  </strong>
                </span>
              )}
              {diagData.phoneStatus?.webhook_configuration?.whatsapp_business_account && (
                <span>
                  WABA Callback:{' '}
                  <strong className="font-mono-code text-[var(--ink-primary)] break-all">
                    {diagData.phoneStatus.webhook_configuration.whatsapp_business_account}
                  </strong>
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {[
                { label: 'Meta API', ok: diagData.configured },
                { label: 'Verify Token', ok: Boolean(diagData.hasVerifyToken) },
                { label: 'App Secret HMAC', ok: Boolean(diagData.hasAppSecret) },
                { label: 'Cloudinary', ok: Boolean(diagData.cloudinaryConfigured) },
                { label: `Admin SIMs (${diagData.adminPhoneCount ?? 0})`, ok: (diagData.adminPhoneCount ?? 0) > 0 },
              ].map((item) => (
                <div
                  key={item.label}
                  className={`px-2.5 py-1.5 rounded-md border text-[11px] font-medium flex items-center justify-between gap-1 ${
                    item.ok
                      ? 'border-[var(--cta-emerald)]/30 bg-[var(--cta-emerald)]/5 text-[var(--cta-emerald)]'
                      : 'border-[var(--status-crimson)]/30 bg-[var(--status-crimson)]/5 text-[var(--status-crimson)]'
                  }`}
                >
                  <span className="truncate">{item.label}</span>
                  <span className="font-semibold shrink-0">{item.ok ? 'OK' : 'Missing'}</span>
                </div>
              ))}
            </div>

            {diagData.callbackUrlHint && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-linen)] px-2.5 py-2">
                <div className="min-w-0">
                  <span className="text-[11px] text-[var(--ink-muted)] block">Server Webhook Callback URL</span>
                  <code className="font-mono-code text-[11px] text-[var(--ink-primary)] break-all">{diagData.callbackUrlHint}</code>
                  {diagData.callbackUrlHint.includes('ais-dev-') && (
                    <span className="block text-[11px] text-[var(--status-amber)] mt-0.5">
                      Preview URL requires login cookies — use your published app URL in Meta Webhook settings.
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(diagData.callbackUrlHint || '');
                    setCopiedWebhookUrl(true);
                    setTimeout(() => setCopiedWebhookUrl(false), 1800);
                  }}
                  className="shrink-0 min-h-[32px] px-2.5 rounded border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedWebhookUrl ? <Check className="w-3.5 h-3.5 text-[var(--cta-emerald)]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedWebhookUrl ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}

            {diagData.subscribedAppsError && (
              <p className="text-[11px] text-[var(--status-crimson)]">
                WABA subscription check error: {diagData.subscribedAppsError}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {(
                [
                  { id: 'actionable', label: 'Messages & Errors' },
                  { id: 'all', label: 'All Events' },
                  { id: 'statuses', label: 'Delivery Ticks' },
                ] as const
              ).map((tab) => {
                const active = diagFilter === tab.id;
                const count = diagData.recentEvents.filter((ev) => {
                  if (tab.id === 'all') return true;
                  if (tab.id === 'statuses') return ev.type === 'status' && ev.ok;
                  return !(ev.type === 'status' && ev.ok);
                }).length;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setDiagFilter(tab.id)}
                    className={`min-h-[28px] px-2.5 rounded text-[11px] font-semibold border cursor-pointer ${
                      active
                        ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)] border-[var(--ink-primary)]'
                        : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] border-[var(--border-hairline)]'
                    }`}
                  >
                    {tab.label} ({count})
                  </button>
                );
              })}
            </div>

            {(() => {
              const filteredEvents = diagData.recentEvents.filter((ev) => {
                if (diagFilter === 'all') return true;
                if (diagFilter === 'statuses') return ev.type === 'status' && ev.ok;
                return !(ev.type === 'status' && ev.ok);
              });
              if (filteredEvents.length === 0) {
                return (
                  <p className="text-[var(--ink-muted)] py-1">
                    {diagData.recentEvents.length === 0
                      ? 'No webhook traffic received yet. Text the bot or click Subscribe Account above.'
                      : 'No events in this filter yet. Switch to All Events or send a test message.'}
                  </p>
                );
              }
              return (
                <ul className="divide-y divide-[var(--border-hairline)] max-h-80 overflow-y-auto">
                  {filteredEvents.slice(0, 25).map((ev, i) => {
                    const timeStr = new Date(ev.at).toLocaleTimeString('en-KE', {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                      hour12: false,
                      timeZone: 'Africa/Nairobi',
                    });
                    const detailParts = [
                      ev.type.toUpperCase(),
                      ev.msgType ? ev.msgType : '',
                      ev.hasImage ? 'IMG' : '',
                      ev.senderLast4 ? `…${ev.senderLast4}` : '',
                      ev.commandType ? ev.commandType : '',
                      ev.errorCode !== undefined ? `code ${ev.errorCode}` : '',
                      ev.reason ? ev.reason : '',
                    ].filter(Boolean);
                    const subErrors = [
                      ev.errorDetails ? `Meta: ${ev.errorDetails}` : '',
                      ev.mediaDownloadError ? `Download: ${ev.mediaDownloadError}` : '',
                      ev.cloudinaryError ? `Cloudinary: ${ev.cloudinaryError}` : '',
                      ev.outboundError ? `Reply send: ${ev.outboundError}` : '',
                    ].filter(Boolean);
                    return (
                      <li key={ev.id || `${ev.at}-${i}`} className="py-2 space-y-0.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono-code text-[11px] text-[var(--ink-secondary)]">
                            {timeStr} · {detailParts.join(' · ')}
                          </span>
                          <span className={`font-semibold text-[11px] shrink-0 ${ev.ok ? 'text-[var(--cta-emerald)]' : 'text-[var(--status-crimson)]'}`}>
                            {ev.ok
                              ? ev.cloudinaryOk === false
                                ? 'OK (Cloudinary fallback)'
                                : 'OK'
                              : ev.outboundOk
                                ? 'Recovered (replied)'
                                : ev.errorCode !== undefined
                                  ? `Failed (${ev.errorCode})`
                                  : ev.outboundError || 'Failed'}
                          </span>
                        </div>
                        {subErrors.length > 0 && (
                          <p className="font-mono-code text-[11px] text-[var(--status-crimson)] break-words">
                            {subErrors.join(' | ')}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              );
            })()}
          </div>
        )}

        {aiLogs && (
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--ink-primary)]">Recent AI Calls ({aiLogs.length})</span>
              <span className="text-[11px] text-[var(--ink-muted)]">Shows model, latency &amp; failover status</span>
            </div>
            {aiLogs.length === 0 ? (
              <p className="text-[var(--ink-muted)]">No AI calls logged yet.</p>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)] max-h-72 overflow-y-auto">
                {aiLogs.slice(0, 20).map((log, i) => {
                  const time = new Date(log.createdAt).toLocaleTimeString('en-KE', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  });
                  return (
                    <li key={`${log.id ?? log.createdAt}-${i}`} className="py-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-mono-code text-[11px] text-[var(--ink-primary)] break-all">
                          {time} · {log.feature} · {log.model} · {log.latencyMs}ms
                        </div>
                        {log.errorSummary && (
                          <div className="text-[11px] text-[var(--status-crimson)] break-all">{log.errorSummary}</div>
                        )}
                      </div>
                      <span
                        className={`font-semibold text-[11px] shrink-0 ${
                          !log.ok
                            ? 'text-[var(--status-crimson)]'
                            : log.fallbackUsed
                              ? 'text-[var(--status-amber)]'
                              : 'text-[var(--cta-emerald)]'
                        }`}
                      >
                        {!log.ok ? 'Error' : log.fallbackUsed ? 'Failover OK' : 'Primary OK'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </section>

      {/* Staff Email RBAC */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-4">
        <h3 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">Team Access (Google Sign-In)</h3>
        <form onSubmit={handleInviteStaff} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
          <label className="text-xs font-medium text-[var(--ink-secondary)]">
            Google Email
            <input type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="staff@shop.co.ke" className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] text-sm" />
          </label>
          <label className="text-xs font-medium text-[var(--ink-secondary)]">
            Full Name
            <input value={inviteName} onChange={(e) => setInviteName(e.target.value)} placeholder="Amina Hassan" className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] text-sm" />
          </label>
          <label className="text-xs font-medium text-[var(--ink-secondary)]">
            Role
            <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'rep' | 'owner')} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] text-sm">
              <option value="rep">REP — Sales &amp; Service</option>
              <option value="owner">OWNER — Admin &amp; Approvals</option>
            </select>
          </label>
          <button type="submit" disabled={inviteBusy} className="min-h-[44px] sm:min-h-[38px] px-4 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer">
            <UserPlus className="w-4 h-4" />
            {inviteBusy ? 'Adding...' : 'Approve Email'}
          </button>
        </form>

        {staffLoading ? (
          <p className="text-xs text-[var(--ink-muted)]">Loading team list...</p>
        ) : (
          <ul className="divide-y divide-[var(--border-hairline)]">
            {staff.map((m) => (
              <li key={`${m.id}-${m.email}`} className="py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--ink-primary)] truncate">{m.fullName}</p>
                  <p className="text-xs font-mono-code text-[var(--ink-muted)] truncate">
                    {m.email} · {m.role === 'owner' ? 'OWNER' : m.role === 'pending' ? 'pending' : 'REP'} · {m.isActive ? 'active' : 'pending'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmRevoke(m)}
                  className="min-h-[44px] sm:min-h-[34px] px-3 rounded-lg text-xs font-medium text-[var(--status-crimson)] border border-[var(--status-crimson)]/40 hover:bg-[var(--status-crimson-bg)] inline-flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <AppPagesGuide
        featureFlags={shop?.featureFlags}
        onNavigate={onNavigate}
        onNotify={onNotify}
      />

      <AdminModal
        open={Boolean(confirmRevoke)}
        onClose={() => setConfirmRevoke(null)}
        title="Remove Team Access?"
        subtitle={confirmRevoke?.email}
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--ink-secondary)]">
            This account will immediately lose access to internal shop screens and be moved back to pending.
          </p>
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={() => setConfirmRevoke(null)} className="min-h-[44px] sm:min-h-[38px] px-4 rounded-lg text-xs font-semibold border border-[var(--border-strong)] cursor-pointer">
              Cancel
            </button>
            <button type="button" disabled={revoking} onClick={handleConfirmRevoke} className="min-h-[44px] sm:min-h-[38px] px-4 rounded-lg text-xs font-semibold bg-[var(--status-crimson)] text-white disabled:opacity-50 cursor-pointer">
              {revoking ? 'Removing...' : 'Confirm Remove'}
            </button>
          </div>
        </div>
      </AdminModal>
    </div>
  );
}
