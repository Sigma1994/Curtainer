import { useCallback, useEffect, useRef, useState } from 'react';
import { authFetch } from '../lib/firebase.ts';
import type { Lead, LowStockAlert, MpesaTransaction, Order, OrderPayment, SlaEscalationLog } from '../lib/db/types.ts';
import type {
  AdminFabric,
  AdminShop,
  AdminStaffMember,
  AdminSummaryResponse,
  AttributionRow,
  LeadsFilterCounts,
  LeadsResponseMeta,
  LinkedOrderSummary,
} from '../components/admin/adminConstants.ts';
import type { LeadPeriodFilter, PaymentAndFundiSummary, RepAttributionRow } from '../lib/metrics.ts';

export interface AdminInsightsData {
  attribution: AttributionRow[];
  mpesaTransactions: MpesaTransaction[];
  lowStockAlerts: LowStockAlert[];
  slaLogs: SlaEscalationLog[];
  pulseDigest?: { summaryText?: string; headline?: string };
  orderPayments?: OrderPayment[];
  paymentLedgerSummary?: PaymentAndFundiSummary;
  repAttribution?: RepAttributionRow[];
}

export interface PaginatedState<T> {
  items: T[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  loading: boolean;
  error: string | null;
}

export function useAdminData() {
  const [summary, setSummary] = useState<AdminSummaryResponse | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [ordersState, setOrdersState] = useState<PaginatedState<Order>>({
    items: [],
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
    loading: false,
    error: null,
  });
  const [orderStatus, setOrderStatus] = useState<string>('all');
  const [orderQuery, setOrderQuery] = useState<string>('');

  const [leadsState, setLeadsState] = useState<PaginatedState<Lead>>({
    items: [],
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
    loading: false,
    error: null,
  });
  const [leadStatus, setLeadStatus] = useState<string>('open');
  const [leadPeriod, setLeadPeriod] = useState<LeadPeriodFilter>('30d');
  const [leadQuery, setLeadQuery] = useState<string>('');
  const [leadsCounts, setLeadsCounts] = useState<LeadsFilterCounts | null>(null);
  const [leadsMeta, setLeadsMeta] = useState<LeadsResponseMeta>({
    period: '30d',
    periodLabel: 'Last 30 days',
    slaThresholdMinutes: 15,
    searchOverrodeFilters: false,
  });
  const [linkedOrdersByLeadId, setLinkedOrdersByLeadId] = useState<Record<string, LinkedOrderSummary>>({});
  const [staffNamesById, setStaffNamesById] = useState<Record<string, string>>({});

  const [fabrics, setFabrics] = useState<AdminFabric[]>([]);
  const [fabricsLoading, setFabricsLoading] = useState(false);
  const [fabricsLoaded, setFabricsLoaded] = useState(false);

  const [insights, setInsights] = useState<AdminInsightsData | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(false);

  const [staff, setStaff] = useState<AdminStaffMember[]>([]);
  const [staffLoading, setStaffLoading] = useState(false);
  const [staffLoaded, setStaffLoaded] = useState(false);

  const abortRefs = useRef<Record<string, AbortController>>({});

  const beginAbortable = (key: string): AbortSignal => {
    abortRefs.current[key]?.abort();
    const ctrl = new AbortController();
    abortRefs.current[key] = ctrl;
    return ctrl.signal;
  };

  useEffect(() => {
    const refs = abortRefs.current;
    return () => {
      Object.values(refs).forEach((c) => c.abort());
    };
  }, []);

  const fetchSummary = useCallback(async () => {
    const signal = beginAbortable('summary');
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const res = await authFetch('/api/admin/summary', { signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load shop summary.');
      setSummary(data);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setSummaryError((err as Error).message || 'Could not load summary.');
      }
    } finally {
      if (!signal.aborted) setSummaryLoading(false);
    }
  }, []);

  const fetchOrders = useCallback(
    async (page = ordersState.page, status = orderStatus, q = orderQuery) => {
      const signal = beginAbortable('orders');
      setOrdersState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: '20',
          status,
          q,
        });
        const res = await authFetch(`/api/admin/orders?${params.toString()}`, { signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load orders.');
        setOrdersState({
          items: data.orders ?? [],
          page: data.page ?? page,
          limit: data.limit ?? 20,
          total: data.total ?? 0,
          totalPages: data.totalPages ?? 1,
          loading: false,
          error: null,
        });
        if (data.staffNamesById) setStaffNamesById((prev) => ({ ...prev, ...data.staffNamesById }));
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setOrdersState((prev) => ({ ...prev, loading: false, error: (err as Error).message }));
        }
      }
    },
    [orderQuery, orderStatus, ordersState.page]
  );

  const fetchLeads = useCallback(
    async (
      page = leadsState.page,
      status = leadStatus,
      q = leadQuery,
      period: LeadPeriodFilter = leadPeriod
    ) => {
      const signal = beginAbortable('leads');
      setLeadsState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: '20',
          status,
          q,
          period,
        });
        const res = await authFetch(`/api/admin/leads?${params.toString()}`, { signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load quotes.');
        setLeadsState({
          items: data.leads ?? [],
          page: data.page ?? page,
          limit: data.limit ?? 20,
          total: data.total ?? 0,
          totalPages: data.totalPages ?? 1,
          loading: false,
          error: null,
        });
        if (data.counts) setLeadsCounts(data.counts);
        if (data.meta) setLeadsMeta(data.meta);
        if (data.linkedOrdersByLeadId) setLinkedOrdersByLeadId(data.linkedOrdersByLeadId);
        if (data.staffNamesById) setStaffNamesById((prev) => ({ ...prev, ...data.staffNamesById }));
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setLeadsState((prev) => ({ ...prev, loading: false, error: (err as Error).message }));
        }
      }
    },
    [leadPeriod, leadQuery, leadStatus, leadsState.page]
  );

  const fetchFabrics = useCallback(async () => {
    const signal = beginAbortable('fabrics');
    setFabricsLoading(true);
    try {
      const res = await authFetch('/api/fabrics?all=true', { signal });
      const data = await res.json();
      if (res.ok) {
        setFabrics(data.fabrics ?? []);
        setFabricsLoaded(true);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        console.error(err);
      }
    } finally {
      if (!signal.aborted) setFabricsLoading(false);
    }
  }, []);

  const fetchInsights = useCallback(async () => {
    const signal = beginAbortable('insights');
    setInsightsLoading(true);
    try {
      const res = await authFetch('/api/admin/insights', { signal });
      const data = await res.json();
      if (res.ok) setInsights(data);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        console.error(err);
      }
    } finally {
      if (!signal.aborted) setInsightsLoading(false);
    }
  }, []);

  const fetchStaff = useCallback(async () => {
    const signal = beginAbortable('staff');
    setStaffLoading(true);
    try {
      const res = await authFetch('/api/admin/staff', { signal });
      const data = await res.json();
      if (res.ok) {
        setStaff(data.staff ?? []);
        setStaffLoaded(true);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        console.error(err);
      }
    } finally {
      if (!signal.aborted) setStaffLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSummary();
  }, [fetchSummary]);

  // Optimistic / local state updaters (no full refetch waterfall)
  const updateShopLocal = useCallback((nextShop: AdminShop) => {
    setSummary((prev) => (prev ? { ...prev, shop: nextShop } : prev));
  }, []);

  const upsertOrderLocal = useCallback((order: Order) => {
    setOrdersState((prev) => {
      const idx = prev.items.findIndex((o) => o.id === order.id);
      if (idx >= 0) {
        const next = [...prev.items];
        next[idx] = order;
        return { ...prev, items: next };
      }
      return { ...prev, items: [order, ...prev.items], total: prev.total + 1 };
    });
  }, []);

  const upsertLeadLocal = useCallback((lead: Lead) => {
    setLeadsState((prev) => {
      const idx = prev.items.findIndex((l) => l.id === lead.id);
      if (idx >= 0) {
        const next = [...prev.items];
        next[idx] = lead;
        return { ...prev, items: next };
      }
      return prev;
    });
  }, []);

  const upsertFabricLocal = useCallback((fabric: AdminFabric) => {
    const catOrder: Record<string, number> = {
      main_curtain: 0,
      sheer: 1,
      blackout_lining: 2,
      blinds: 3,
    };
    const sortFn = (a: AdminFabric, b: AdminFabric) => {
      const catDiff = (catOrder[a.category] ?? 9) - (catOrder[b.category] ?? 9);
      if (catDiff !== 0) return catDiff;
      return a.sku.localeCompare(b.sku, undefined, { numeric: true, sensitivity: 'base' });
    };
    setFabrics((prev) => {
      const idx = prev.findIndex((f) => f.id === fabric.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], ...fabric };
        return next.sort(sortFn);
      }
      return [...prev, fabric].sort(sortFn);
    });
  }, []);

  const removeFabricLocal = useCallback((fabricId: string) => {
    setFabrics((prev) => prev.filter((f) => f.id !== fabricId));
  }, []);

  const applyPaymentKpiDelta = useCallback((amountKes: number) => {
    setSummary((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        kpis: {
          ...prev.kpis,
          paidTodayEatKes: prev.kpis.paidTodayEatKes + amountKes,
          paidTodayKes: prev.kpis.paidTodayKes + amountKes,
          paidTodayTxCount: (prev.kpis.paidTodayTxCount ?? 0) + 1,
          paidThisMonthEatKes: (prev.kpis.paidThisMonthEatKes ?? 0) + amountKes,
          paidThisMonthTxCount: (prev.kpis.paidThisMonthTxCount ?? 0) + 1,
          totalCollectedKes: prev.kpis.totalCollectedKes + amountKes,
          outstandingBalancesKes: Math.max(0, (prev.kpis.outstandingBalancesKes ?? 0) - amountKes),
        },
      };
    });
  }, []);

  return {
    summary,
    summaryLoading,
    summaryError,
    fetchSummary,
    ordersState,
    orderStatus,
    setOrderStatus,
    orderQuery,
    setOrderQuery,
    fetchOrders,
    leadsState,
    leadStatus,
    setLeadStatus,
    leadPeriod,
    setLeadPeriod,
    leadQuery,
    setLeadQuery,
    leadsCounts,
    leadsMeta,
    linkedOrdersByLeadId,
    staffNamesById,
    fetchLeads,
    fabrics,
    fabricsLoading,
    fabricsLoaded,
    fetchFabrics,
    insights,
    insightsLoading,
    fetchInsights,
    staff,
    setStaff,
    staffLoading,
    staffLoaded,
    fetchStaff,
    updateShopLocal,
    upsertOrderLocal,
    upsertLeadLocal,
    upsertFabricLocal,
    removeFabricLocal,
    applyPaymentKpiDelta,
  };
}
