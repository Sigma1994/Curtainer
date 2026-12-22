import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardEdit,
  ExternalLink,
  LogOut,
  MessageSquareText,
  Plus,
  Search,
  Send,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import type {
  Fabric,
  FabricRoll,
  InstallationGalleryItem,
  Lead,
  Order,
  ShopFeatureFlags,
} from '../../lib/db/types.ts';
import { authFetch } from '../../lib/firebase.ts';
import { formatKes } from '../../lib/router.ts';
import { PhotoUploadControl } from './PhotoUploadControl.tsx';

interface AdminCockpitProps {
  heroImageUrl?: string;
  gallery?: InstallationGalleryItem[];
  onSignOut?: () => void | Promise<void>;
  onNavigateTrack: (token: string) => void;
  onCatalogUpdated?: () => void;
}

type OwnerTab = 'orders' | 'fabrics' | 'settings';

type AdminFabric = Fabric & {
  rolls?: FabricRoll[];
  totalAvailableMeters?: number;
  totalUnreservedMeters?: number;
};

interface AdminShop {
  id: string;
  name: string;
  mpesaShortcode: string;
  whatsappOfficialNumber: string;
  adminWhatsappPhones?: string[];
  visitFeeKes: number;
  featureFlags: ShopFeatureFlags;
}

interface StaffUserRow {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: 'owner' | 'staff' | 'fundi' | 'pending';
  isActive: boolean;
}

interface AdminOverviewData {
  shop: AdminShop;
  kpis: {
    paidTodayKes: number;
    openQuotesKes: number;
    unansweredCount: number;
    lowStockCount: number;
  };
  leads: Lead[];
  orders: Order[];
  fabrics: AdminFabric[];
  rolls: FabricRoll[];
}

const DEFAULT_FLAGS: ShopFeatureFlags = {
  enableStaffDesk: false,
  enableStaffLeadLogging: false,
  enableDarajaStk: false,
  enableFundiWorkbench: false,
  enableWholesaleCredit: false,
  enableWhatsappAdminBot: true,
  enableExecutiveVault: false,
};

function formatStatusLabel(status: string): string {
  switch (status) {
    case 'new':
    case 'needs_followup':
      return 'Needs Reply';
    case 'called':
    case 'contacted':
      return 'Called';
    case 'booked':
    case 'visit_booked':
      return 'Visit Booked';
    case 'converted':
      return 'Converted';
    case 'measured':
      return 'Measured';
    case 'cutting':
      return 'Cutting';
    case 'tailoring':
      return 'Tailoring';
    case 'qc_ready':
      return 'Ready';
    case 'dispatched':
      return 'Dispatched';
    case 'installed':
      return 'Installed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return status.replace(/_/g, ' ');
  }
}

export function AdminCockpit({
  heroImageUrl,
  gallery = [],
  onSignOut,
  onNavigateTrack,
  onCatalogUpdated,
}: AdminCockpitProps) {
  const [tab, setTab] = useState<OwnerTab>('orders');
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [staffList, setStaffList] = useState<StaffUserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Orders & Quotes filters and modals
  const [searchQuery, setSearchQuery] = useState('');
  const [payingOrder, setPayingOrder] = useState<Order | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'mpesa' | 'cash' | 'rtgs'>('mpesa');
  const [payReceipt, setPayReceipt] = useState('');
  const [payBusy, setPayBusy] = useState(false);

  const [waybillOrder, setWaybillOrder] = useState<Order | null>(null);
  const [wbCompany, setWbCompany] = useState('Tahmeed Coach');
  const [wbDestination, setWbDestination] = useState('');
  const [wbPlate, setWbPlate] = useState('');
  const [wbDriverPhone, setWbDriverPhone] = useState('');
  const [wbCode, setWbCode] = useState('');
  const [wbBusy, setWbBusy] = useState(false);

  // Quick Admin Command (Paste WhatsApp Update)
  const [quickCmd, setQuickCmd] = useState('');
  const [quickCmdBusy, setQuickCmdBusy] = useState(false);
  const [quickCmdReply, setQuickCmdReply] = useState<string | null>(null);

  // Convert Quote (#QT-XXXX) -> Order modal
  const [convertingLead, setConvertingLead] = useState<Lead | null>(null);
  const [convDeposit, setConvDeposit] = useState('');
  const [convTotal, setConvTotal] = useState('');
  const [convMethod, setConvMethod] = useState<'mpesa' | 'cash' | 'rtgs'>('mpesa');
  const [convReceipt, setConvReceipt] = useState('');
  const [convBusy, setConvBusy] = useState(false);

  // Update Order Details modal (Measured Sizes, Stage, Delivery Note, Finished Photo)
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [editStatus, setEditStatus] = useState<Order['status']>('measured');
  const [editMeasures, setEditMeasures] = useState('');
  const [editDeliveryNote, setEditDeliveryNote] = useState('');
  const [editPhotoUrl, setEditPhotoUrl] = useState('');
  const [editBusy, setEditBusy] = useState(false);

  // Fabrics & Prices state
  const [fabricDrafts, setFabricDrafts] = useState<
    Record<string, { retailPriceKes: string; wholesalePriceKes: string; rollLengthM: string }>
  >({});
  const [savingFabricId, setSavingFabricId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSku, setNewSku] = useState('');
  const [newCategory, setNewCategory] = useState<'main_curtain' | 'sheer' | 'blackout_lining' | 'blinds'>('main_curtain');
  const [newRollWidth, setNewRollWidth] = useState<'140' | '280' | '300'>('280');
  const [newRetail, setNewRetail] = useState('1850');
  const [newWholesale, setNewWholesale] = useState('1150');
  const [newRollLength, setNewRollLength] = useState('30');
  const [newRollCount, setNewRollCount] = useState('8');
  const [newBusy, setNewBusy] = useState(false);

  // Simple Settings state
  const [shopName, setShopName] = useState('');
  const [shortCode, setShortCode] = useState('');
  const [whatsappNum, setWhatsappNum] = useState('');
  const [adminWhatsappInput, setAdminWhatsappInput] = useState('');
  const [visitFeeInput, setVisitFeeInput] = useState('1000');
  const [flags, setFlags] = useState<ShopFeatureFlags>(DEFAULT_FLAGS);
  const [savingSettings, setSavingSettings] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<'staff' | 'owner' | 'fundi'>('staff');
  const [inviteBusy, setInviteBusy] = useState(false);

  const notify = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const loadAll = useCallback(async () => {
    try {
      const [ovRes, stRes] = await Promise.all([
        authFetch('/api/admin/overview'),
        authFetch('/api/admin/staff'),
      ]);
      if (!ovRes.ok) {
        const err = await ovRes.json().catch(() => ({}));
        notify('err', err.error || 'Could not load shop dashboard.');
        return;
      }
      const ov = (await ovRes.json()) as AdminOverviewData;
      setData(ov);
      setShopName(ov.shop.name);
      setShortCode(ov.shop.mpesaShortcode);
      setWhatsappNum(ov.shop.whatsappOfficialNumber);
      setAdminWhatsappInput((ov.shop.adminWhatsappPhones ?? []).join(', '));
      setVisitFeeInput(String(ov.shop.visitFeeKes ?? 1000));
      setFlags({ ...DEFAULT_FLAGS, ...ov.shop.featureFlags });

      const drafts: Record<string, { retailPriceKes: string; wholesalePriceKes: string; rollLengthM: string }> = {};
      for (const f of ov.fabrics) {
        const rollLen = f.rolls?.[0]?.initialMeters ?? 30;
        drafts[f.id] = {
          retailPriceKes: String(f.retailPriceKes),
          wholesalePriceKes: String(f.wholesaleTiers.tier1_1_4),
          rollLengthM: String(rollLen),
        };
      }
      setFabricDrafts(drafts);

      if (stRes.ok) {
        const stJson = await stRes.json();
        setStaffList(Array.isArray(stJson.staff) ? stJson.staff : []);
      }
    } catch (err) {
      notify('err', (err as Error).message || 'Network error.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const filteredOrders = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return data.orders;
    return data.orders.filter((o) =>
      `${o.orderCode} ${o.customerName} ${o.customerPhone} ${o.estateOrTown}`.toLowerCase().includes(q)
    );
  }, [data, searchQuery]);

  const filteredLeads = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return data.leads;
    return data.leads.filter((l) =>
      `${l.leadCode} ${l.customerName ?? ''} ${l.customerPhone} ${l.estate ?? ''}`.toLowerCase().includes(q)
    );
  }, [data, searchQuery]);

  const handleMarkPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingOrder) return;
    setPayBusy(true);
    try {
      const res = await authFetch(`/api/orders/${payingOrder.id}/mark-paid`, {
        method: 'POST',
        body: JSON.stringify({
          amountKes: Number(payAmount),
          method: payMethod,
          receiptRef: payReceipt.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not record payment.');
        return;
      }
      notify('ok', `Payment recorded for ${payingOrder.orderCode}.`);
      setPayingOrder(null);
      setPayAmount('');
      setPayReceipt('');
      await loadAll();
    } finally {
      setPayBusy(false);
    }
  };

  const handleSaveWaybill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!waybillOrder) return;
    setWbBusy(true);
    try {
      const res = await authFetch('/api/orders/waybill', {
        method: 'POST',
        body: JSON.stringify({
          orderId: waybillOrder.id,
          busCompany: wbCompany.trim(),
          destination: wbDestination.trim() || waybillOrder.estateOrTown,
          plateNumber: wbPlate.trim(),
          driverPhone: wbDriverPhone.trim(),
          waybillCode: wbCode.trim() || `WB-${waybillOrder.orderCode.replace(/[^0-9]/g, '')}`,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not save delivery note.');
        return;
      }
      notify('ok', `Delivery note saved for ${waybillOrder.orderCode}.`);
      setWaybillOrder(null);
      setWbPlate('');
      setWbDriverPhone('');
      setWbCode('');
      await loadAll();
    } finally {
      setWbBusy(false);
    }
  };

  const handleQuickAdminCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = quickCmd.trim();
    if (!text) return;
    setQuickCmdBusy(true);
    setQuickCmdReply(null);
    try {
      const res = await authFetch('/api/whatsapp/admin-command', {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not run command.');
        return;
      }
      setQuickCmdReply(json.replyText || 'Done.');
      setQuickCmd('');
      onCatalogUpdated?.();
      await loadAll();
    } finally {
      setQuickCmdBusy(false);
    }
  };

  const handleConvertLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!convertingLead) return;
    setConvBusy(true);
    try {
      const res = await authFetch('/api/orders/manual-convert', {
        method: 'POST',
        body: JSON.stringify({
          leadId: convertingLead.id,
          depositPaidKes: Number(convDeposit || 0),
          totalAgreedKes: convTotal ? Number(convTotal) : undefined,
          paymentMethod: convMethod,
          receiptRef: convReceipt.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not create order.');
        return;
      }
      notify('ok', `${convertingLead.leadCode} converted to ${json.order.orderCode}.`);
      setConvertingLead(null);
      setConvDeposit('');
      setConvTotal('');
      setConvReceipt('');
      await loadAll();
    } finally {
      setConvBusy(false);
    }
  };

  const handleSaveOrderDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOrder) return;
    setEditBusy(true);
    try {
      const res = await authFetch(`/api/orders/${editingOrder.id}/details`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: editStatus,
          measuredSummary: editMeasures.trim(),
          deliveryNote: editDeliveryNote.trim(),
          photoUrl: editPhotoUrl.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not update order.');
        return;
      }
      notify('ok', `${editingOrder.orderCode} updated.`);
      setEditingOrder(null);
      setEditPhotoUrl('');
      await loadAll();
    } finally {
      setEditBusy(false);
    }
  };

  const handleSaveFabric = async (fabric: AdminFabric) => {
    const draft = fabricDrafts[fabric.id];
    if (!draft) return;
    setSavingFabricId(fabric.id);
    try {
      const res = await authFetch(`/api/fabrics/${fabric.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          retailPriceKes: Number(draft.retailPriceKes),
          wholesalePriceKes: Number(draft.wholesalePriceKes),
          rollLengthM: Number(draft.rollLengthM),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not update fabric.');
        return;
      }
      notify('ok', `${fabric.sku} saved.`);
      onCatalogUpdated?.();
      await loadAll();
    } finally {
      setSavingFabricId(null);
    }
  };

  const handleToggleStock = async (fabric: AdminFabric) => {
    const res = await authFetch(`/api/fabrics/${fabric.id}/stock-toggle`, {
      method: 'PATCH',
      body: JSON.stringify({}),
    });
    const json = await res.json();
    if (!res.ok) {
      notify('err', json.error || 'Could not update stock status.');
      return;
    }
    notify('ok', `${fabric.sku} marked ${json.status === 'low' ? 'Low Stock' : 'In Stock'}.`);
    onCatalogUpdated?.();
    await loadAll();
  };

  const handleAddFabric = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewBusy(true);
    try {
      const res = await authFetch('/api/fabrics', {
        method: 'POST',
        body: JSON.stringify({
          name: newName.trim(),
          sku: newSku.trim().toUpperCase(),
          category: newCategory,
          rollWidthCm: Number(newRollWidth),
          retailPriceKes: Number(newRetail),
          wholesalePriceKes: Number(newWholesale),
          rollLengthM: Number(newRollLength),
          rollCount: Number(newRollCount),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not add curtain.');
        return;
      }
      notify('ok', `Added ${json.fabric.sku} to catalog.`);
      setAddOpen(false);
      setNewName('');
      setNewSku('');
      onCatalogUpdated?.();
      await loadAll();
    } finally {
      setNewBusy(false);
    }
  };

  const handleSaveSettings = async (nextFlags: ShopFeatureFlags = flags) => {
    setSavingSettings(true);
    try {
      const res = await authFetch('/api/shop/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          name: shopName.trim(),
          mpesaShortcode: shortCode.trim(),
          whatsappOfficialNumber: whatsappNum.trim(),
          adminWhatsappPhones: adminWhatsappInput
            .split(/[,\n]/)
            .map((s) => s.trim())
            .filter(Boolean),
          visitFeeKes: Number(visitFeeInput || 1000),
          featureFlags: nextFlags,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not save settings.');
        return;
      }
      setFlags(json.shop.featureFlags);
      notify('ok', 'Shop settings saved.');
      onCatalogUpdated?.();
      await loadAll();
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleFlag = async (key: keyof ShopFeatureFlags) => {
    const next = { ...flags, [key]: !flags[key] };
    setFlags(next);
    await handleSaveSettings(next);
  };

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setInviteBusy(true);
    try {
      const res = await authFetch('/api/admin/staff', {
        method: 'POST',
        body: JSON.stringify({
          email: inviteEmail.trim(),
          fullName: inviteName.trim(),
          role: inviteRole,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not add staff email.');
        return;
      }
      setStaffList(json.staff ?? []);
      setInviteEmail('');
      setInviteName('');
      notify('ok', 'Staff email approved.');
    } finally {
      setInviteBusy(false);
    }
  };

  const handleRemoveStaff = async (id: number) => {
    const res = await authFetch(`/api/admin/staff/${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (!res.ok) {
      notify('err', json.error || 'Could not remove staff member.');
      return;
    }
    setStaffList(json.staff ?? []);
    notify('ok', 'Staff access removed.');
  };

  if (loading && !data) {
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-12 space-y-4">
        <div className="h-9 w-64 rounded-lg bg-[var(--bg-linen)] animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
          ))}
        </div>
        <div className="h-64 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
        <div>
          <p className="text-xs font-medium text-[var(--accent-brass-hover)]">Owner Dashboard</p>
          <h1 className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
            {data?.shop.name || 'Al-Noor Atelier'}
          </h1>
        </div>
        {onSignOut && (
          <button
            type="button"
            onClick={() => onSignOut()}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--border-strong)] hover:bg-[var(--bg-linen)] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        )}
      </div>

      {toast && (
        <div
          className={`px-4 py-3 rounded-lg text-sm font-medium flex items-center justify-between gap-3 ${
            toast.kind === 'ok'
              ? 'bg-[var(--cta-emerald-soft)] text-[var(--cta-emerald)] border border-[var(--cta-emerald)]/30'
              : 'bg-[var(--status-crimson-bg)] text-[var(--status-crimson)] border border-[var(--status-crimson)]/30'
          }`}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Top 4 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">Paid Today (M-Pesa)</p>
          <p className="mt-2 font-serif-editorial text-2xl sm:text-3xl font-semibold tabular-nums text-[var(--cta-emerald)]">
            {formatKes(data?.kpis.paidTodayKes ?? 0)}
          </p>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">Open Quotes &amp; Deposits</p>
          <p className="mt-2 font-serif-editorial text-2xl sm:text-3xl font-semibold tabular-nums text-[var(--ink-primary)]">
            {formatKes(data?.kpis.openQuotesKes ?? 0)}
          </p>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">Unanswered Inquiries</p>
          <p className="mt-2 font-serif-editorial text-2xl sm:text-3xl font-semibold tabular-nums text-[var(--ink-primary)]">
            {data?.kpis.unansweredCount ?? 0}
          </p>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">Low Fabric Rolls</p>
          <p
            className={`mt-2 font-serif-editorial text-2xl sm:text-3xl font-semibold tabular-nums ${
              (data?.kpis.lowStockCount ?? 0) > 0 ? 'text-[var(--status-amber)]' : 'text-[var(--ink-primary)]'
            }`}
          >
            {data?.kpis.lowStockCount ?? 0}
          </p>
        </div>
      </div>

      {/* 3 Simple Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[var(--border-hairline)] pb-3">
        {[
          { id: 'orders' as const, label: 'Orders & Quotes' },
          { id: 'fabrics' as const, label: 'Fabrics & Prices' },
          { id: 'settings' as const, label: 'Simple Settings' },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
              tab === item.id
                ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)]'
                : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* TAB 1: ORDERS & QUOTES */}
      {tab === 'orders' && (
        <div className="space-y-6">
          {/* Quick Admin Command (Paste WhatsApp Update) */}
          <form
            onSubmit={handleQuickAdminCommand}
            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4 sm:p-5 space-y-3"
          >
            <div className="flex items-center gap-2">
              <MessageSquareText className="w-4 h-4 text-[var(--accent-brass-hover)]" />
              <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
                Quick Admin Command (Paste WhatsApp Update)
              </h2>
            </div>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                value={quickCmd}
                onChange={(e) => setQuickCmd(e.target.value)}
                placeholder="e.g. #ORD-8821: Lounge 305x258cm, Master 182x241cm  or  paid #QT-4091 25000"
                className="flex-1 px-3.5 py-2.5 rounded-lg text-sm bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={quickCmdBusy || !quickCmd.trim()}
                className="px-4 py-2.5 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                {quickCmdBusy ? 'Running...' : 'Apply'}
              </button>
            </div>
            {quickCmdReply && (
              <div className="rounded-lg bg-[var(--bg-alabaster)] border border-[var(--cta-emerald)]/30 p-3 text-xs text-[var(--ink-primary)] whitespace-pre-line flex items-start justify-between gap-3">
                <span>{quickCmdReply}</span>
                <button
                  type="button"
                  onClick={() => setQuickCmdReply(null)}
                  className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer shrink-0"
                  aria-label="Clear reply"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </form>

          <div className="relative max-w-md">
            <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search #QT-XXXX, #ORD-XXXX, name, or phone"
              className="w-full pl-10 pr-4 py-2.5 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
            />
          </div>

          <section className="space-y-3">
            <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">Orders</h2>
            {filteredOrders.length === 0 ? (
              <p className="text-sm text-[var(--ink-secondary)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5">
                No matching orders found.
              </p>
            ) : (
              <div className="space-y-3">
                {filteredOrders.map((order) => {
                  const balance = Math.max(0, order.totalAgreedKes - order.depositPaidKes);
                  return (
                    <div
                      key={order.id}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-3 text-xs">
                          <span className="font-mono-code font-bold text-[var(--ink-primary)]">{order.orderCode}</span>
                          <span className="text-[var(--ink-secondary)]">{formatStatusLabel(order.status)}</span>
                          <span className="text-[var(--ink-muted)]">{order.estateOrTown}</span>
                        </div>
                        <p className="text-base font-semibold text-[var(--ink-primary)]">{order.customerName}</p>
                        <p className="text-xs font-mono-code text-[var(--ink-secondary)]">+{order.customerPhone}</p>
                        {order.measuredSummary && (
                          <p className="text-xs text-[var(--ink-secondary)] pt-0.5">
                            Measures: {order.measuredSummary}
                          </p>
                        )}
                        {order.deliveryNote && (
                          <p className="text-xs text-[var(--ink-secondary)] pt-0.5">
                            Delivery Note: {order.deliveryNote}
                          </p>
                        )}
                        {order.waybillInfo && (
                          <p className="text-xs text-[var(--cta-emerald)] inline-flex items-center gap-1.5 pt-1">
                            <Truck className="w-3.5 h-3.5" />
                            {order.waybillInfo.busCompany} ({order.waybillInfo.plateNumber}), Waybill{' '}
                            {order.waybillInfo.waybillCode}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                        <div className="text-left sm:text-right text-xs tabular-nums">
                          <p className="font-semibold text-[var(--ink-primary)]">
                            Total: {formatKes(order.totalAgreedKes)}
                          </p>
                          <p className="text-[var(--cta-emerald)]">Paid: {formatKes(order.depositPaidKes)}</p>
                          {balance > 0 && (
                            <p className="text-[var(--status-amber)] font-medium">Balance: {formatKes(balance)}</p>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingOrder(order);
                              setEditStatus(order.status);
                              setEditMeasures(order.measuredSummary || '');
                              setEditDeliveryNote(order.deliveryNote || '');
                              setEditPhotoUrl('');
                            }}
                            className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--accent-brass)] text-[var(--ink-primary)] bg-[var(--bg-alabaster)] hover:bg-[var(--accent-brass-soft)] inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <ClipboardEdit className="w-3.5 h-3.5" />
                            Update Order
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPayingOrder(order);
                              setPayAmount(String(balance > 0 ? balance : order.totalAgreedKes));
                              setPayMethod('mpesa');
                              setPayReceipt('');
                            }}
                            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Mark Paid
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setWaybillOrder(order);
                              setWbCompany(order.waybillInfo?.busCompany || 'Tahmeed Coach');
                              setWbDestination(order.waybillInfo?.destination || order.estateOrTown);
                              setWbPlate(order.waybillInfo?.plateNumber || '');
                              setWbDriverPhone(order.waybillInfo?.driverPhone || '');
                              setWbCode(order.waybillInfo?.waybillCode || '');
                            }}
                            className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--border-strong)] hover:bg-[var(--bg-alabaster)] inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Truck className="w-3.5 h-3.5" />
                            Delivery / Waybill
                          </button>
                          <button
                            type="button"
                            onClick={() => onNavigateTrack(order.trackingToken)}
                            className="px-3 py-2 rounded-lg text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer"
                          >
                            Track Link
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="space-y-3 pt-2">
            <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">Recent Quotes</h2>
            {filteredLeads.length === 0 ? (
              <p className="text-sm text-[var(--ink-secondary)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5">
                No matching quotes found.
              </p>
            ) : (
              <div className="space-y-2.5">
                {filteredLeads.map((lead) => {
                  const waDigits = lead.customerPhone.replace(/\D/g, '');
                  return (
                    <div
                      key={lead.id}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-4 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2.5 text-xs">
                          <span className="font-mono-code font-bold text-[var(--ink-primary)]">{lead.leadCode}</span>
                          <span className="text-[var(--ink-secondary)]">{formatStatusLabel(lead.status)}</span>
                          {lead.estate && <span className="text-[var(--ink-muted)]">{lead.estate}</span>}
                        </div>
                        <p className="text-sm font-semibold text-[var(--ink-primary)]">
                          {lead.customerName || 'Walk-in / WhatsApp Customer'}
                        </p>
                        <p className="text-xs font-mono-code text-[var(--ink-secondary)]">+{lead.customerPhone}</p>
                        {lead.measuredSummary && (
                          <p className="text-xs text-[var(--ink-secondary)]">Measures: {lead.measuredSummary}</p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="text-xs font-mono-code tabular-nums text-[var(--ink-primary)]">
                          {formatKes(lead.estMinKes)} to {formatKes(lead.estMaxKes)}
                        </span>
                        {lead.status !== 'converted' && (
                          <button
                            type="button"
                            onClick={() => {
                              setConvertingLead(lead);
                              const mid = Math.round((lead.estMinKes + lead.estMaxKes) / 2);
                              setConvTotal(String(mid || 25000));
                              setConvDeposit(String(Math.round((mid || 25000) * 0.5)));
                              setConvMethod('mpesa');
                              setConvReceipt('');
                            }}
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] cursor-pointer"
                          >
                            Record Payment / Create Order
                          </button>
                        )}
                        <a
                          href={`https://wa.me/${waDigits}`}
                          target="_blank"
                          rel="noreferrer"
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--cta-emerald)] text-[var(--cta-emerald)] hover:bg-[var(--cta-emerald-soft)]"
                        >
                          WhatsApp
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: FABRICS & PRICES */}
      {tab === 'fabrics' && (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                Catalog &amp; Prices
              </h2>
              <p className="text-xs text-[var(--ink-secondary)]">
                Update prices, roll lengths, photos, and stock status directly. Changes show on the storefront right away.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="px-4 py-2.5 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Add New Curtain
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4">
            {(data?.fabrics ?? []).map((fab) => {
              const draft = fabricDrafts[fab.id] ?? {
                retailPriceKes: String(fab.retailPriceKes),
                wholesalePriceKes: String(fab.wholesaleTiers.tier1_1_4),
                rollLengthM: String(fab.rolls?.[0]?.initialMeters ?? 30),
              };
              const isLow = (fab.rolls ?? []).some(
                (r) => r.status === 'low' || r.availableMeters - r.reservedMeters < 6
              );
              return (
                <div
                  key={fab.id}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
                >
                  <div className="lg:col-span-4 space-y-3">
                    <div>
                      <p className="font-mono-code text-xs font-bold text-[var(--ink-secondary)]">{fab.sku}</p>
                      <h3 className="text-base font-semibold text-[var(--ink-primary)]">{fab.name}</h3>
                      <p className="text-xs text-[var(--ink-muted)]">
                        {fab.rollWidthCm}cm wide | {fab.origin} | {(fab.totalUnreservedMeters ?? 0).toFixed(1)}m free
                      </p>
                    </div>
                    <PhotoUploadControl
                      targetType="fabric"
                      targetId={fab.id}
                      currentUrl={fab.media.uploadedPhotoUrl}
                      label="Fabric Photo"
                      onUploaded={() => {
                        onCatalogUpdated?.();
                        loadAll();
                      }}
                    />
                  </div>

                  <div className="lg:col-span-8 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                        Retail Price (KES/m)
                        <input
                          type="number"
                          min={100}
                          value={draft.retailPriceKes}
                          onChange={(e) =>
                            setFabricDrafts((prev) => ({
                              ...prev,
                              [fab.id]: { ...draft, retailPriceKes: e.target.value },
                            }))
                          }
                          className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                        />
                      </label>
                      <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                        Wholesale Price (KES/m)
                        <input
                          type="number"
                          min={100}
                          value={draft.wholesalePriceKes}
                          onChange={(e) =>
                            setFabricDrafts((prev) => ({
                              ...prev,
                              [fab.id]: { ...draft, wholesalePriceKes: e.target.value },
                            }))
                          }
                          className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                        />
                      </label>
                      <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                        Roll Length (m)
                        <input
                          type="number"
                          min={5}
                          max={200}
                          value={draft.rollLengthM}
                          onChange={(e) =>
                            setFabricDrafts((prev) => ({
                              ...prev,
                              [fab.id]: { ...draft, rollLengthM: e.target.value },
                            }))
                          }
                          className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        disabled={savingFabricId === fab.id}
                        onClick={() => handleSaveFabric(fab)}
                        className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] disabled:opacity-50 cursor-pointer"
                      >
                        {savingFabricId === fab.id ? 'Saving...' : 'Save Prices'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleStock(fab)}
                        className={`px-4 py-2 rounded-lg text-xs font-semibold border cursor-pointer ${
                          isLow
                            ? 'border-[var(--status-amber)] bg-[var(--bg-alabaster)] text-[var(--status-amber)]'
                            : 'border-[var(--cta-emerald)] bg-[var(--cta-emerald-soft)] text-[var(--cta-emerald)]'
                        }`}
                      >
                        {isLow ? 'Low Stock (Tap to Mark In Stock)' : 'In Stock (Tap to Mark Low)'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Hero & Lookbook Photos */}
          <section className="pt-4 border-t border-[var(--border-hairline)] space-y-4">
            <h3 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
              Hero &amp; Lookbook Photos
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <PhotoUploadControl
                targetType="hero"
                currentUrl={heroImageUrl}
                label="Homepage Hero Banner Photo"
                onUploaded={() => onCatalogUpdated?.()}
              />
              {gallery.map((item) => (
                <PhotoUploadControl
                  key={item.id}
                  targetType="lookbook"
                  targetId={item.id}
                  currentUrl={item.uploadedImageUrl}
                  label={`${item.title} (${item.estate})`}
                  onUploaded={() => onCatalogUpdated?.()}
                />
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 3: SIMPLE SETTINGS */}
      {tab === 'settings' && (
        <div className="space-y-8 max-w-3xl">
          <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 space-y-4">
            <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">Shop Details</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block text-xs font-medium text-[var(--ink-secondary)] sm:col-span-2">
                Shop Name
                <input
                  type="text"
                  value={shopName}
                  onChange={(e) => setShopName(e.target.value)}
                  className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                />
              </label>
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Till / Paybill Shortcode
                <input
                  type="text"
                  value={shortCode}
                  onChange={(e) => setShortCode(e.target.value)}
                  className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm font-mono-code bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                />
              </label>
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Official Shop WhatsApp Number
                <input
                  type="tel"
                  value={whatsappNum}
                  onChange={(e) => setWhatsappNum(e.target.value)}
                  placeholder="254722884100"
                  className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm font-mono-code bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                />
              </label>
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Home Visit Fee (KES)
                <input
                  type="number"
                  min={0}
                  max={20000}
                  value={visitFeeInput}
                  onChange={(e) => setVisitFeeInput(e.target.value)}
                  className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm font-mono-code bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                />
              </label>
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Authorized Admin WhatsApp SIM(s)
                <input
                  type="text"
                  value={adminWhatsappInput}
                  onChange={(e) => setAdminWhatsappInput(e.target.value)}
                  placeholder="e.g. 254722884100, 254700111222"
                  className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm font-mono-code bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                />
              </label>
            </div>
            <button
              type="button"
              disabled={savingSettings}
              onClick={() => handleSaveSettings()}
              className="px-5 py-2.5 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] disabled:opacity-50 cursor-pointer"
            >
              {savingSettings ? 'Saving...' : 'Save Shop Details'}
            </button>
          </section>

          <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 space-y-5">
            <div>
              <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">Staff Access</h2>
              <p className="text-xs text-[var(--ink-secondary)] mt-1">
                Only emails added below can sign in. Unknown Google accounts are blocked as pending.
              </p>
            </div>

            <form onSubmit={handleAddStaff} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="staff@gmail.com"
                className="sm:col-span-5 px-3 py-2 rounded-lg text-sm bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
              />
              <input
                type="text"
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                placeholder="Name (optional)"
                className="sm:col-span-3 px-3 py-2 rounded-lg text-sm bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
              />
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as 'staff' | 'owner' | 'fundi')}
                className="sm:col-span-2 px-2.5 py-2 rounded-lg text-sm bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
              >
                <option value="staff">Staff</option>
                <option value="owner">Owner</option>
                <option value="fundi">Fundi</option>
              </select>
              <button
                type="submit"
                disabled={inviteBusy}
                className="sm:col-span-2 px-3 py-2 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] disabled:opacity-50 cursor-pointer"
              >
                Add
              </button>
            </form>

            <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
              {staffList.length === 0 ? (
                <p className="py-3 text-xs text-[var(--ink-secondary)]">
                  No staff emails added yet. Add up to 3 or 4 team Google emails above.
                </p>
              ) : (
                staffList.map((member) => (
                  <div key={member.id} className="py-3 flex items-center justify-between gap-3 text-sm">
                    <div>
                      <p className="font-medium text-[var(--ink-primary)]">{member.email}</p>
                      <p className="text-xs text-[var(--ink-secondary)]">
                        {member.fullName} | Role: {member.role} {member.isActive ? '' : '(Inactive)'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveStaff(member.id)}
                      className="p-2 rounded-lg text-[var(--status-crimson)] hover:bg-[var(--status-crimson-bg)] cursor-pointer"
                      aria-label={`Remove ${member.email}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="pt-2 space-y-3 border-t border-[var(--border-hairline)]">
              <label className="flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <p className="text-sm font-medium text-[var(--ink-primary)]">Enable Staff Follow-Up Desk (/staff)</p>
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Lets approved staff view customer quotes and mark them Called or Booked.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={flags.enableStaffDesk}
                  onChange={() => handleToggleFlag('enableStaffDesk')}
                  className="w-5 h-5 accent-[var(--cta-emerald)] cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <p className="text-sm font-medium text-[var(--ink-primary)]">Require Staff Lead Logging</p>
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Reminds staff to log follow-up status on every incoming inquiry.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={flags.enableStaffLeadLogging}
                  onChange={() => handleToggleFlag('enableStaffLeadLogging')}
                  className="w-5 h-5 accent-[var(--cta-emerald)] cursor-pointer"
                />
              </label>
            </div>
          </section>

          <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 space-y-4">
            <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
              Optional Add-On Toggles
            </h2>
            {[
              {
                key: 'enableWhatsappAdminBot' as const,
                title: 'Admin WhatsApp AI Bot',
                desc: 'Lets authorized Admin SIMs update measures, prices, progress photos, and payments via WhatsApp.',
              },
              {
                key: 'enableDarajaStk' as const,
                title: 'Daraja Automated STK Push',
                desc: 'Enable live Safaricom STK push prompts when Daraja credentials are configured.',
              },
              {
                key: 'enableWholesaleCredit' as const,
                title: 'Wholesale 14-Day Credit',
                desc: 'Shows credit limits and bill-to-credit option in the Wholesale Portal.',
              },
              {
                key: 'enableFundiWorkbench' as const,
                title: 'Fundi QR Tailoring',
                desc: 'Enables /fundi job ticket screens and tailoring proof uploads.',
              },
              {
                key: 'enableExecutiveVault' as const,
                title: 'Executive Vault (/executive)',
                desc: 'Enables the optional daily summary vault and setup guide for the owner.',
              },
            ].map((item) => (
              <label key={item.key} className="flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <p className="text-sm font-medium text-[var(--ink-primary)]">{item.title}</p>
                  <p className="text-xs text-[var(--ink-secondary)]">{item.desc}</p>
                </div>
                <input
                  type="checkbox"
                  checked={flags[item.key]}
                  onChange={() => handleToggleFlag(item.key)}
                  className="w-5 h-5 accent-[var(--cta-emerald)] cursor-pointer"
                />
              </label>
            ))}
          </section>
        </div>
      )}

      {/* Modal: Mark Paid */}
      {payingOrder && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <form
            onSubmit={handleMarkPaid}
            className="w-full max-w-md rounded-xl bg-[var(--bg-alabaster)] border border-[var(--border-strong)] p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-serif-editorial text-2xl font-semibold">
                Mark Paid ({payingOrder.orderCode})
              </h3>
              <button type="button" onClick={() => setPayingOrder(null)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Amount Received (KES)
              <input
                type="number"
                required
                min={1}
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              />
            </label>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Payment Method
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as 'mpesa' | 'cash' | 'rtgs')}
                className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              >
                <option value="mpesa">M-Pesa Till / Paybill</option>
                <option value="cash">Cash</option>
                <option value="rtgs">Bank Transfer</option>
              </select>
            </label>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Receipt Reference (Optional)
              <input
                type="text"
                value={payReceipt}
                onChange={(e) => setPayReceipt(e.target.value)}
                placeholder="e.g. SK94H2P10"
                className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              />
            </label>
            <button
              type="submit"
              disabled={payBusy}
              className="w-full py-2.5 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] disabled:opacity-50 cursor-pointer"
            >
              {payBusy ? 'Recording...' : 'Save Payment Receipt'}
            </button>
          </form>
        </div>
      )}

      {/* Modal: Waybill / Delivery Note */}
      {waybillOrder && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveWaybill}
            className="w-full max-w-md rounded-xl bg-[var(--bg-alabaster)] border border-[var(--border-strong)] p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-serif-editorial text-2xl font-semibold">
                Delivery Note ({waybillOrder.orderCode})
              </h3>
              <button type="button" onClick={() => setWaybillOrder(null)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Rider / Bus Company
              <input
                type="text"
                required
                value={wbCompany}
                onChange={(e) => setWbCompany(e.target.value)}
                className="mt-1 w-full px-3.5 py-2 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Destination
                <input
                  type="text"
                  required
                  value={wbDestination}
                  onChange={(e) => setWbDestination(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Number Plate
                <input
                  type="text"
                  required
                  value={wbPlate}
                  onChange={(e) => setWbPlate(e.target.value)}
                  placeholder="KDM 482Q"
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Driver / Rider Phone
                <input
                  type="tel"
                  required
                  value={wbDriverPhone}
                  onChange={(e) => setWbDriverPhone(e.target.value)}
                  placeholder="0722654321"
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Waybill Code
                <input
                  type="text"
                  value={wbCode}
                  onChange={(e) => setWbCode(e.target.value)}
                  placeholder="WB-8821"
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
            </div>
            <button
              type="submit"
              disabled={wbBusy}
              className="w-full py-2.5 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] disabled:opacity-50 cursor-pointer"
            >
              {wbBusy ? 'Saving...' : 'Save & Update Tracking Link'}
            </button>
          </form>
        </div>
      )}

      {/* Modal: Add New Curtain */}
      {addOpen && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <form
            onSubmit={handleAddFabric}
            className="w-full max-w-md rounded-xl bg-[var(--bg-alabaster)] border border-[var(--border-strong)] p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-serif-editorial text-2xl font-semibold">Add New Curtain</h3>
              <button type="button" onClick={() => setAddOpen(false)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Fabric Name
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ottoman Velvet Warm Sand"
                className="mt-1 w-full px-3.5 py-2 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                SKU Code
                <input
                  type="text"
                  required
                  value={newSku}
                  onChange={(e) => setNewSku(e.target.value)}
                  placeholder="TRK-405"
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Width
                <select
                  value={newRollWidth}
                  onChange={(e) => setNewRollWidth(e.target.value as '140' | '280' | '300')}
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                >
                  <option value="280">280cm Wide</option>
                  <option value="300">300cm Extra Wide</option>
                  <option value="140">140cm Standard</option>
                </select>
              </label>
            </div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Category
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as typeof newCategory)}
                className="mt-1 w-full px-3 py-2 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              >
                <option value="main_curtain">Main Curtain</option>
                <option value="sheer">Sheer</option>
                <option value="blackout_lining">Blackout Lining</option>
                <option value="blinds">Blinds</option>
              </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Retail (KES/m)
                <input
                  type="number"
                  required
                  min={100}
                  value={newRetail}
                  onChange={(e) => setNewRetail(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Wholesale (KES/m)
                <input
                  type="number"
                  required
                  min={100}
                  value={newWholesale}
                  onChange={(e) => setNewWholesale(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Roll Length (m)
                <input
                  type="number"
                  required
                  min={5}
                  max={200}
                  value={newRollLength}
                  onChange={(e) => setNewRollLength(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Initial Rolls
                <input
                  type="number"
                  required
                  min={1}
                  max={50}
                  value={newRollCount}
                  onChange={(e) => setNewRollCount(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
            </div>
            <button
              type="submit"
              disabled={newBusy}
              className="w-full py-2.5 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] disabled:opacity-50 cursor-pointer"
            >
              {newBusy ? 'Adding...' : 'Add Curtain to Storefront'}
            </button>
          </form>
        </div>
      )}
      {/* Modal: Convert Quote (#QT-XXXX) -> Order */}
      {convertingLead && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <form
            onSubmit={handleConvertLead}
            className="w-full max-w-md rounded-xl bg-[var(--bg-alabaster)] border border-[var(--border-strong)] p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-serif-editorial text-2xl font-semibold">
                Create Order ({convertingLead.leadCode})
              </h3>
              <button type="button" onClick={() => setConvertingLead(null)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-[var(--ink-secondary)]">
              {convertingLead.customerName || 'Client'} | {convertingLead.estate || 'Nairobi'}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Total Agreed (KES)
                <input
                  type="number"
                  required
                  min={100}
                  value={convTotal}
                  onChange={(e) => setConvTotal(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                Deposit Paid (KES)
                <input
                  type="number"
                  required
                  min={0}
                  value={convDeposit}
                  onChange={(e) => setConvDeposit(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                />
              </label>
            </div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Payment Method
              <select
                value={convMethod}
                onChange={(e) => setConvMethod(e.target.value as 'mpesa' | 'cash' | 'rtgs')}
                className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              >
                <option value="mpesa">M-Pesa Till / Paybill</option>
                <option value="cash">Cash</option>
                <option value="rtgs">Bank Transfer</option>
              </select>
            </label>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Receipt Reference (Optional)
              <input
                type="text"
                value={convReceipt}
                onChange={(e) => setConvReceipt(e.target.value)}
                placeholder="e.g. SK94H2P10"
                className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm font-mono-code bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              />
            </label>
            <button
              type="submit"
              disabled={convBusy}
              className="w-full py-2.5 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] disabled:opacity-50 cursor-pointer"
            >
              {convBusy ? 'Creating...' : 'Confirm Payment & Create Order'}
            </button>
          </form>
        </div>
      )}

      {/* Modal: Update Order Details (Measures, Stage, Delivery Note, Photo) */}
      {editingOrder && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveOrderDetails}
            className="w-full max-w-lg rounded-xl bg-[var(--bg-alabaster)] border border-[var(--border-strong)] p-6 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-serif-editorial text-2xl font-semibold">
                Update {editingOrder.orderCode}
              </h3>
              <button type="button" onClick={() => setEditingOrder(null)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Order Stage
              <select
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value as Order['status'])}
                className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              >
                <option value="visit_booked">Booked</option>
                <option value="measured">Measured</option>
                <option value="cutting">Cutting</option>
                <option value="tailoring">Sewing</option>
                <option value="qc_ready">Ready</option>
                <option value="dispatched">Out for Delivery</option>
                <option value="installed">Delivered</option>
              </select>
            </label>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Measured Sizes
              <input
                type="text"
                value={editMeasures}
                onChange={(e) => setEditMeasures(e.target.value)}
                placeholder="e.g. Lounge 305x258cm, Master 182x241cm"
                className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              />
            </label>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Delivery / Waybill Note
              <input
                type="text"
                value={editDeliveryNote}
                onChange={(e) => setEditDeliveryNote(e.target.value)}
                placeholder="e.g. Rider John 0722112233 leaving at 2pm"
                className="mt-1 w-full px-3.5 py-2.5 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              />
            </label>
            <PhotoUploadControl
              targetType="fundi"
              targetId={editingOrder.id}
              currentUrl={editPhotoUrl || undefined}
              label="Upload Finished Photo (Optional)"
              onUploaded={(url) => setEditPhotoUrl(url)}
            />
            <button
              type="submit"
              disabled={editBusy}
              className="w-full py-2.5 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] disabled:opacity-50 cursor-pointer"
            >
              {editBusy ? 'Saving...' : 'Save Order Update'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
