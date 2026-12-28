import React, { useCallback, useEffect, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import type { FundiPaidFrom, InstallationGalleryItem, Lead, LeadStatus, LifecycleStage, Order, OrderStatus } from '../../lib/db/types.ts';
import { authFetch } from '../../lib/firebase.ts';
import { LIFECYCLE_STAGE_LABELS } from '../../lib/order-lifecycle.ts';
import type { AdminTab } from '../../lib/router.ts';
import { useAdminData } from '../../hooks/useAdminData.ts';
import { LEAD_STATUS_LABELS, buildFundiCutNoteUrl, ORDER_EDIT_STAGES, ORDER_STATUS_LABELS } from './adminConstants.ts';
import { AdminKpiStrip } from './AdminKpiStrip.tsx';
import { AdminLayout } from './AdminLayout.tsx';
import { AdminModal } from './AdminModal.tsx';
import { FabricsManagerTab } from './FabricsManagerTab.tsx';
import { InsightsTab } from './InsightsTab.tsx';
import { OrdersPipelineTab } from './OrdersPipelineTab.tsx';
import { PhotoUploadControl } from './PhotoUploadControl.tsx';
import { QuickCommandDrawer } from './QuickCommandDrawer.tsx';
import { QuotesInboxTab } from './QuotesInboxTab.tsx';
import { SettingsStaffTab } from './SettingsStaffTab.tsx';

interface AdminCockpitProps {
  initialTab?: AdminTab;
  heroImageUrl?: string;
  gallery?: InstallationGalleryItem[];
  onSignOut?: () => void | Promise<void>;
  onNavigate: (to: string) => void;
  onNavigateTrack: (token: string) => void;
  onCatalogUpdated?: () => void;
}

export function AdminCockpit({
  initialTab = 'orders',
  heroImageUrl,
  gallery,
  onSignOut,
  onNavigate,
  onNavigateTrack,
  onCatalogUpdated,
}: AdminCockpitProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);
  const [quickCmdOpen, setQuickCmdOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);

  const data = useAdminData();

  const notify = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    window.setTimeout(() => setToast((cur) => (cur?.msg === msg ? null : cur)), 3800);
  }, []);

  // Lazy-load only the active tab's data
  useEffect(() => {
    if (activeTab === 'orders') data.fetchOrders(1, data.orderStatus, data.orderQuery);
    else if (activeTab === 'quotes') data.fetchLeads(1, data.leadStatus, data.leadQuery, data.leadPeriod);
    else if (activeTab === 'fabrics' && !data.fabricsLoaded) data.fetchFabrics();
    else if (activeTab === 'insights') data.fetchInsights();
    else if (activeTab === 'settings' && !data.staffLoaded) data.fetchStaff();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // Modal states
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [editStatus, setEditStatus] = useState<OrderStatus>('measured');
  const [editMeasures, setEditMeasures] = useState('');
  const [editDeliveryNote, setEditDeliveryNote] = useState('');
  const [editPhotoUrl, setEditPhotoUrl] = useState('');
  const [editBusy, setEditBusy] = useState(false);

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

  const [convertingLead, setConvertingLead] = useState<Lead | null>(null);
  const [convDeposit, setConvDeposit] = useState('');
  const [convTotal, setConvTotal] = useState('');
  const [convRef, setConvRef] = useState('');
  const [convBusy, setConvBusy] = useState(false);

  const [voidingOrder, setVoidingOrder] = useState<Order | null>(null);
  const [voidReason, setVoidReason] = useState('Cancelled by customer');
  const [voidBusy, setVoidBusy] = useState(false);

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
          photoUrl: editPhotoUrl || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not update order.');
      data.upsertOrderLocal(json.order);
      data.fetchSummary();
      setEditingOrder(null);
      notify(`Updated ${json.order.orderCode}.`);
    } catch (err) {
      notify((err as Error).message, true);
    } finally {
      setEditBusy(false);
    }
  };

  const handleMarkPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingOrder) return;
    setPayBusy(true);
    try {
      const res = await authFetch(`/api/orders/${payingOrder.id}/mark-paid`, {
        method: 'POST',
        body: JSON.stringify({ amountKes: Number(payAmount), method: payMethod, receiptRef: payReceipt }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Payment failed.');
      data.upsertOrderLocal(json.order);
      data.applyPaymentKpiDelta(Number(payAmount));
      data.fetchSummary();
      setPayingOrder(null);
      notify(`Recorded payment for ${json.order.orderCode}.`);
    } catch (err) {
      notify((err as Error).message, true);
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
          busCompany: wbCompany,
          destination: wbDestination,
          plateNumber: wbPlate,
          driverPhone: wbDriverPhone,
          waybillCode: wbCode,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not save waybill.');
      data.upsertOrderLocal(json.order);
      setWaybillOrder(null);
      notify(`Waybill saved for ${json.order.orderCode}.`);
    } catch (err) {
      notify((err as Error).message, true);
    } finally {
      setWbBusy(false);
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
          paymentMethod: 'mpesa',
          receiptRef: convRef,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not create order.');
      data.upsertLeadLocal({ ...convertingLead, status: 'converted' });
      data.upsertOrderLocal(json.order);
      data.fetchLeads(data.leadsState.page, data.leadStatus, data.leadQuery, data.leadPeriod);
      data.fetchSummary();
      setConvertingLead(null);
      notify(`Created ${json.order.orderCode} from ${convertingLead.leadCode}.`);
    } catch (err) {
      notify((err as Error).message, true);
    } finally {
      setConvBusy(false);
    }
  };

  const handleUpdateLeadStatus = async (lead: Lead, status: LeadStatus, extra?: { lostReason?: string }) => {
    try {
      const res = await authFetch(`/api/admin/leads/${lead.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, ...(extra?.lostReason ? { lostReason: extra.lostReason } : {}) }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not update quote.');
      data.upsertLeadLocal(json.lead);
      data.fetchLeads(data.leadsState.page, data.leadStatus, data.leadQuery, data.leadPeriod);
      data.fetchSummary();
      notify(`Marked ${lead.leadCode} as ${LEAD_STATUS_LABELS[status] ?? status}.`);
    } catch (err) {
      notify((err as Error).message, true);
    }
  };

  const handleTakeOverLead = async (lead: Lead) => {
    try {
      const res = await authFetch(`/api/leads/${lead.id}/takeover`, { method: 'PATCH' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not take over thread.');
      data.upsertLeadLocal(json.lead);
      notify(`You now own ${lead.leadCode}.`);
    } catch (err) {
      notify((err as Error).message, true);
    }
  };

  const handleLifecycleUpdate = async (
    order: Order,
    body: { lifecycleStage?: LifecycleStage; externalFundiCost?: number; fundiPaidFrom?: FundiPaidFrom }
  ) => {
    try {
      const res = await authFetch(`/api/orders/${order.id}/lifecycle`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not update order.');
      data.upsertOrderLocal(json.order);
      data.fetchSummary();
      notify(
        body.lifecycleStage
          ? `Moved ${order.orderCode} to ${LIFECYCLE_STAGE_LABELS[body.lifecycleStage]}.`
          : `Saved external fundi cost on ${order.orderCode}.`
      );
    } catch (err) {
      notify((err as Error).message, true);
    }
  };

  const handleApproveCredit = async (order: Order, approved: boolean) => {
    try {
      const res = await authFetch(`/api/orders/${order.id}/approve-credit`, {
        method: 'POST',
        body: JSON.stringify({ approved }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not update credit approval.');
      data.upsertOrderLocal(json.order);
      notify(approved ? `Credit approved on ${order.orderCode} — dispatch unlocked.` : `Credit approval revoked on ${order.orderCode}.`);
    } catch (err) {
      notify((err as Error).message, true);
    }
  };

  const handleCopySpecSheet = async (order: Order) => {
    try {
      const res = await authFetch(`/api/orders/${order.id}/spec-sheet`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not load spec sheet.');
      await navigator.clipboard.writeText(json.specText);
      notify(`Copied WhatsApp spec sheet for ${order.orderCode}.`);
    } catch (err) {
      notify((err as Error).message || 'Could not copy spec sheet.', true);
    }
  };

  const handleConfirmVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidingOrder) return;
    setVoidBusy(true);
    try {
      const res = await authFetch(`/api/orders/${voidingOrder.id}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason: voidReason.trim() || 'Voided by owner' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not void order.');
      data.upsertOrderLocal(json.order);
      data.fetchSummary();
      notify(`Voided ${voidingOrder.orderCode}.`);
      setVoidingOrder(null);
    } catch (err) {
      notify((err as Error).message, true);
    } finally {
      setVoidBusy(false);
    }
  };

  return (
    <AdminLayout
      shopName={data.summary?.shop.name || 'Al-Noor Atelier'}
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      counts={data.summary?.counts}
      featureFlags={data.summary?.shop.featureFlags}
      onOpenQuickCommand={() => setQuickCmdOpen(true)}
      onNavigate={onNavigate}
      onSignOut={onSignOut}
    >
      {toast && (
        <div
          role={toast.isError ? 'alert' : 'status'}
          aria-live="polite"
          className={`rounded-lg px-4 py-3 text-sm font-medium border ${
            toast.isError
              ? 'bg-[var(--status-crimson-bg)] text-[var(--status-crimson)] border-[var(--status-crimson)]/40'
              : 'bg-[var(--cta-emerald-soft)] text-[var(--cta-emerald)] border-[var(--cta-emerald)]/30'
          }`}
        >
          {toast.msg}
        </div>
      )}

      {data.summaryError && (
        <p role="alert" className="rounded-lg bg-[var(--status-crimson-bg)] text-[var(--status-crimson)] px-4 py-3 text-sm">
          {data.summaryError}
        </p>
      )}

      <AdminKpiStrip kpis={data.summary?.kpis} loading={data.summaryLoading} />

      {activeTab === 'orders' && (
        <OrdersPipelineTab
          state={data.ordersState}
          statusFilter={data.orderStatus}
          query={data.orderQuery}
          staffNamesById={data.staffNamesById}
          onStatusChange={(s) => { data.setOrderStatus(s); data.fetchOrders(1, s, data.orderQuery); }}
          onQueryChange={(q) => { data.setOrderQuery(q); data.fetchOrders(1, data.orderStatus, q); }}
          onPageChange={(p) => data.fetchOrders(p, data.orderStatus, data.orderQuery)}
          onEditOrder={(o) => {
            setEditingOrder(o);
            setEditStatus(o.status);
            setEditMeasures(o.measuredSummary || '');
            setEditDeliveryNote(o.deliveryNote || '');
            setEditPhotoUrl('');
          }}
          onMarkPaid={(o) => {
            const bal = Math.max(0, o.totalAgreedKes - o.depositPaidKes);
            setPayingOrder(o);
            setPayAmount(String(bal > 0 ? bal : o.totalAgreedKes));
            setPayMethod('mpesa');
            setPayReceipt('');
          }}
          onWaybill={(o) => {
            setWaybillOrder(o);
            setWbCompany(o.waybillInfo?.busCompany || 'Tahmeed Coach');
            setWbDestination(o.waybillInfo?.destination || o.estateOrTown);
            setWbPlate(o.waybillInfo?.plateNumber || '');
            setWbDriverPhone(o.waybillInfo?.driverPhone || '');
            setWbCode(o.waybillInfo?.waybillCode || '');
          }}
          onNavigateTrack={onNavigateTrack}
          onLifecycleUpdate={handleLifecycleUpdate}
          onApproveCredit={handleApproveCredit}
          onCopySpecSheet={handleCopySpecSheet}
          onVoidOrder={(o) => {
            setVoidingOrder(o);
            setVoidReason('Cancelled by customer');
          }}
        />
      )}

      {activeTab === 'quotes' && (
        <QuotesInboxTab
          state={data.leadsState}
          statusFilter={data.leadStatus}
          periodFilter={data.leadPeriod}
          query={data.leadQuery}
          counts={data.leadsCounts}
          meta={data.leadsMeta}
          linkedOrdersByLeadId={data.linkedOrdersByLeadId}
          staffNamesById={data.staffNamesById}
          onStatusChange={(s) => {
            data.setLeadStatus(s);
            data.fetchLeads(1, s, data.leadQuery, data.leadPeriod);
          }}
          onPeriodChange={(p) => {
            data.setLeadPeriod(p);
            data.fetchLeads(1, data.leadStatus, data.leadQuery, p);
          }}
          onQueryChange={(q) => {
            data.setLeadQuery(q);
            data.fetchLeads(1, data.leadStatus, q, data.leadPeriod);
          }}
          onPageChange={(p) => data.fetchLeads(p, data.leadStatus, data.leadQuery, data.leadPeriod)}
          onConvertLead={(l) => {
            setConvertingLead(l);
            setConvTotal(String(Math.round((l.estMinKes + l.estMaxKes) / 2)));
            setConvDeposit('0');
            setConvRef('');
          }}
          onUpdateLeadStatus={handleUpdateLeadStatus}
          onTakeOverLead={handleTakeOverLead}
          onViewOrder={(orderCode) => {
            data.setOrderStatus('all');
            data.setOrderQuery(orderCode);
            setActiveTab('orders');
            data.fetchOrders(1, 'all', orderCode);
          }}
        />
      )}

      {activeTab === 'fabrics' && (
        <FabricsManagerTab
          fabrics={data.fabrics}
          loading={data.fabricsLoading}
          heroImageUrl={heroImageUrl}
          gallery={gallery}
          onFabricUpdated={data.upsertFabricLocal}
          onFabricDeleted={data.removeFabricLocal}
          onNotify={notify}
          onCatalogChanged={() => {
            data.fetchSummary();
            onCatalogUpdated?.();
          }}
        />
      )}

      {activeTab === 'insights' && (
        <InsightsTab insights={data.insights} loading={data.insightsLoading} onNotify={notify} />
      )}

      {activeTab === 'settings' && (
        <SettingsStaffTab
          shop={data.summary?.shop}
          staff={data.staff}
          staffLoading={data.staffLoading}
          onShopUpdated={data.updateShopLocal}
          onStaffUpdated={data.setStaff}
          onNavigate={onNavigate}
          onNotify={notify}
        />
      )}

      <QuickCommandDrawer
        open={quickCmdOpen}
        onClose={() => setQuickCmdOpen(false)}
        defaultPhone={data.summary?.shop.adminWhatsappPhones?.[0] || data.summary?.shop.whatsappOfficialNumber}
        onExecuted={() => {
          data.fetchSummary();
          if (activeTab === 'orders') data.fetchOrders(data.ordersState.page, data.orderStatus, data.orderQuery);
          if (activeTab === 'quotes') data.fetchLeads(data.leadsState.page, data.leadStatus, data.leadQuery, data.leadPeriod);
        }}
      />

      {/* Update Order Modal */}
      <AdminModal open={Boolean(editingOrder)} onClose={() => setEditingOrder(null)} title={editingOrder ? `Update ${editingOrder.orderCode}` : 'Update Order'}>
        {editingOrder && (
          <form onSubmit={handleSaveOrderDetails} className="space-y-3.5">
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Order Stage
              <select value={editStatus} onChange={(e) => setEditStatus(e.target.value as OrderStatus)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]">
                {ORDER_EDIT_STAGES.map((st) => <option key={st} value={st}>{ORDER_STATUS_LABELS[st]}</option>)}
              </select>
            </label>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Measured Sizes
              <input value={editMeasures} onChange={(e) => setEditMeasures(e.target.value)} placeholder="e.g. Lounge 305x258cm, Master 182x241cm" className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]" />
            </label>
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Delivery / Waybill Note
              <input value={editDeliveryNote} onChange={(e) => setEditDeliveryNote(e.target.value)} placeholder="e.g. Rider John 0722112233 at 2pm" className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]" />
            </label>
            <PhotoUploadControl targetType="fundi" targetId={editingOrder.id} currentUrl={editPhotoUrl || undefined} label="Finished Photo (Optional)" onUploaded={setEditPhotoUrl} />
            <a href={buildFundiCutNoteUrl({ ...editingOrder, measuredSummary: editMeasures.trim() || editingOrder.measuredSummary })} target="_blank" rel="noopener noreferrer" className="w-full min-h-[44px] sm:min-h-[38px] rounded-lg text-xs font-semibold border border-[var(--cta-emerald)] text-[var(--cta-emerald)] inline-flex items-center justify-center gap-1.5">
              <MessageSquare className="w-4 h-4" /> Send Cut Note to Fundi (WhatsApp)
            </a>
            <button type="submit" disabled={editBusy} className="w-full min-h-[44px] rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] disabled:opacity-50 cursor-pointer">
              {editBusy ? 'Saving...' : 'Save Order Update'}
            </button>
          </form>
        )}
      </AdminModal>

      {/* Mark Paid Modal */}
      <AdminModal open={Boolean(payingOrder)} onClose={() => setPayingOrder(null)} title={payingOrder ? `Record Payment — ${payingOrder.orderCode}` : 'Record Payment'}>
        <form onSubmit={handleMarkPaid} className="space-y-3">
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">Amount (KES)<input type="number" min={1} required value={payAmount} onChange={(e) => setPayAmount(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]" /></label>
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">Method<select value={payMethod} onChange={(e) => setPayMethod(e.target.value as 'mpesa' | 'cash' | 'rtgs')} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]"><option value="mpesa">M-Pesa</option><option value="cash">Cash</option><option value="rtgs">Bank / RTGS</option></select></label>
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">Receipt / Reference<input value={payReceipt} onChange={(e) => setPayReceipt(e.target.value)} placeholder="e.g. SK94H2P10" className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)] font-mono-code" /></label>
          <button type="submit" disabled={payBusy} className="w-full min-h-[44px] rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white disabled:opacity-50 cursor-pointer">{payBusy ? 'Saving...' : 'Confirm Payment'}</button>
        </form>
      </AdminModal>

      {/* Waybill Modal */}
      <AdminModal open={Boolean(waybillOrder)} onClose={() => setWaybillOrder(null)} title={waybillOrder ? `Waybill — ${waybillOrder.orderCode}` : 'Waybill'}>
        <form onSubmit={handleSaveWaybill} className="space-y-3">
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">Bus / Courier<input required value={wbCompany} onChange={(e) => setWbCompany(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]" /></label>
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">Destination<input required value={wbDestination} onChange={(e) => setWbDestination(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]" /></label>
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">Plate Number<input required value={wbPlate} onChange={(e) => setWbPlate(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)] font-mono-code" /></label>
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">Driver Phone<input required value={wbDriverPhone} onChange={(e) => setWbDriverPhone(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)] font-mono-code" /></label>
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">Waybill Code<input required value={wbCode} onChange={(e) => setWbCode(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)] font-mono-code" /></label>
          <button type="submit" disabled={wbBusy} className="w-full min-h-[44px] rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-white disabled:opacity-50 cursor-pointer">{wbBusy ? 'Saving...' : 'Save Waybill'}</button>
        </form>
      </AdminModal>

      {/* Convert Lead to Order Modal */}
      <AdminModal open={Boolean(convertingLead)} onClose={() => setConvertingLead(null)} title={convertingLead ? `Create Order — ${convertingLead.leadCode}` : 'Create Order'}>
        <form onSubmit={handleConvertLead} className="space-y-3">
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">Agreed Total (KES)<input type="number" min={1} required value={convTotal} onChange={(e) => setConvTotal(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]" /></label>
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">Deposit Paid (KES)<input type="number" min={0} required value={convDeposit} onChange={(e) => setConvDeposit(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]" /></label>
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">M-Pesa Ref (Optional)<input value={convRef} onChange={(e) => setConvRef(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)] font-mono-code" /></label>
          <button type="submit" disabled={convBusy} className="w-full min-h-[44px] rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white disabled:opacity-50 cursor-pointer">{convBusy ? 'Creating...' : 'Create Order'}</button>
        </form>
      </AdminModal>

      {/* Void Order Modal */}
      <AdminModal open={Boolean(voidingOrder)} onClose={() => setVoidingOrder(null)} title={voidingOrder ? `Void Order — ${voidingOrder.orderCode}` : 'Void Order'}>
        <form onSubmit={handleConfirmVoid} className="space-y-3">
          <p className="text-xs text-[var(--ink-secondary)]">
            Only the OWNER can void an order. This marks the order cancelled and records the reason on the internal timeline.
          </p>
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">
            Reason
            <input required value={voidReason} onChange={(e) => setVoidReason(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)]" />
          </label>
          <button type="submit" disabled={voidBusy} className="w-full min-h-[44px] rounded-lg text-sm font-semibold bg-[var(--status-crimson)] text-white disabled:opacity-50 cursor-pointer">
            {voidBusy ? 'Voiding...' : 'Confirm Void Order'}
          </button>
        </form>
      </AdminModal>
    </AdminLayout>
  );
}
