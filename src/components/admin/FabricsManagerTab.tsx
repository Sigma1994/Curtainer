import React, { useMemo, useState } from 'react';
import { Eye, EyeOff, ImagePlus, PackagePlus, Plus, Save, Search, Trash2 } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import type { Fabric, InstallationGalleryItem } from '../../lib/db/types.ts';
import { getFabricLowStockState, LOW_STOCK_THRESHOLD_METERS } from '../../lib/metrics.ts';
import type { AdminFabric } from './adminConstants.ts';
import { AdminModal } from './AdminModal.tsx';
import { FabricPhotoStudio } from './FabricPhotoStudio.tsx';
import { RestockRollsModal } from './RestockRollsModal.tsx';
import { ShowroomMediaPanel } from './ShowroomMediaPanel.tsx';

interface FabricsManagerTabProps {
  fabrics: AdminFabric[];
  loading: boolean;
  heroImageUrl?: string;
  gallery?: InstallationGalleryItem[];
  onFabricUpdated: (fabric: AdminFabric) => void;
  onFabricDeleted?: (fabricId: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
  onCatalogChanged?: () => void;
}

interface FabricDraft {
  retailPriceKes: string;
  tier1: string;
  tier2: string;
  tier3: string;
  rollLengthM: string;
}

type SortKey = 'category_sku' | 'price_asc' | 'price_desc' | 'stock_asc' | 'missing_photo';

const CATEGORY_LABELS: Record<Fabric['category'], string> = {
  main_curtain: 'Main Curtain',
  sheer: 'Sheer',
  blackout_lining: 'Blackout Lining',
  blinds: 'Blinds',
};

const CATEGORY_ORDER: Record<Fabric['category'], number> = {
  main_curtain: 0,
  sheer: 1,
  blackout_lining: 2,
  blinds: 3,
};

export function FabricsManagerTab({
  fabrics,
  loading,
  heroImageUrl,
  gallery,
  onFabricUpdated,
  onFabricDeleted,
  onNotify,
  onCatalogChanged,
}: FabricsManagerTabProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SortKey>('category_sku');
  const [drafts, setDrafts] = useState<Record<string, FabricDraft>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [photoFabric, setPhotoFabric] = useState<AdminFabric | null>(null);
  const [restockFabricId, setRestockFabricId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);

  const [newName, setNewName] = useState('');
  const [newSku, setNewSku] = useState('');
  const [newCategory, setNewCategory] = useState<Fabric['category']>('main_curtain');
  const [newWidth, setNewWidth] = useState('280');
  const [newRetail, setNewRetail] = useState('1850');
  const [newW1, setNewW1] = useState('1200');
  const [newW2, setNewW2] = useState('1120');
  const [newW3, setNewW3] = useState('1050');
  const [newRollLen, setNewRollLen] = useState('30');
  const [newRollCount, setNewRollCount] = useState('5');
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const catalogStats = useMemo(() => {
    const counts = {
      all: fabrics.length,
      main_curtain: 0,
      sheer: 0,
      blackout_lining: 0,
      blinds: 0,
      published: 0,
      withPhoto: 0,
    };
    for (const f of fabrics) {
      counts[f.category] = (counts[f.category] ?? 0) + 1;
      if (f.isPublished) counts.published += 1;
      if (f.media?.uploadedPhotoUrl) counts.withPhoto += 1;
    }
    return counts;
  }, [fabrics]);

  const duplicateSkuMatch = useMemo(() => {
    const trimmed = newSku.trim().toUpperCase();
    if (!trimmed) return null;
    return fabrics.find((f) => f.sku.toUpperCase() === trimmed) ?? null;
  }, [fabrics, newSku]);

  const getDraft = (f: AdminFabric): FabricDraft =>
    drafts[f.id] ?? {
      retailPriceKes: String(f.retailPriceKes),
      tier1: String(f.wholesaleTiers.tier1_1_4),
      tier2: String(f.wholesaleTiers.tier2_5_14),
      tier3: String(f.wholesaleTiers.tier3_15_plus),
      rollLengthM: String(f.standardRollMeters ?? f.rolls?.[0]?.initialMeters ?? 30),
    };

  const isDirty = (f: AdminFabric): boolean => {
    const d = drafts[f.id];
    if (!d) return false;
    const baseLen = String(f.standardRollMeters ?? f.rolls?.[0]?.initialMeters ?? 30);
    return (
      d.retailPriceKes !== String(f.retailPriceKes) ||
      d.tier1 !== String(f.wholesaleTiers.tier1_1_4) ||
      d.tier2 !== String(f.wholesaleTiers.tier2_5_14) ||
      d.tier3 !== String(f.wholesaleTiers.tier3_15_plus) ||
      d.rollLengthM !== baseLen
    );
  };

  const updateDraft = (f: AdminFabric, patch: Partial<FabricDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [f.id]: { ...getDraft(f), ...patch },
    }));
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = fabrics.filter((f) => {
      if (category !== 'all' && f.category !== category) return false;
      if (!q) return true;
      return (
        f.name.toLowerCase().includes(q) ||
        f.sku.toLowerCase().includes(q) ||
        CATEGORY_LABELS[f.category].toLowerCase().includes(q)
      );
    });

    return list.slice().sort((a, b) => {
      if (sortBy === 'price_asc') return a.retailPriceKes - b.retailPriceKes;
      if (sortBy === 'price_desc') return b.retailPriceKes - a.retailPriceKes;
      if (sortBy === 'stock_asc') {
        const am = a.totalUnreservedMeters ?? a.totalAvailableMeters ?? 0;
        const bm = b.totalUnreservedMeters ?? b.totalAvailableMeters ?? 0;
        return am - bm;
      }
      if (sortBy === 'missing_photo') {
        const ap = a.media?.uploadedPhotoUrl ? 1 : 0;
        const bp = b.media?.uploadedPhotoUrl ? 1 : 0;
        if (ap !== bp) return ap - bp;
      }
      const catDiff = (CATEGORY_ORDER[a.category] ?? 9) - (CATEGORY_ORDER[b.category] ?? 9);
      if (catDiff !== 0) return catDiff;
      return a.sku.localeCompare(b.sku, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [category, fabrics, query, sortBy]);

  const handleSaveRow = async (f: AdminFabric) => {
    const d = getDraft(f);
    setSavingId(f.id);
    try {
      const res = await authFetch(`/api/fabrics/${f.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          retailPriceKes: Number(d.retailPriceKes),
          wholesaleTiers: {
            tier1_1_4: Number(d.tier1),
            tier2_5_14: Number(d.tier2),
            tier3_15_plus: Number(d.tier3),
          },
          rollLengthM: Number(d.rollLengthM),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save fabric changes.');
      onFabricUpdated(data.fabric);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[f.id];
        return next;
      });
      onNotify(`Saved ${f.sku} prices & roll length.`);
      onCatalogChanged?.();
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setSavingId(null);
    }
  };

  const handleTogglePublished = async (f: AdminFabric) => {
    setSavingId(f.id);
    try {
      const res = await authFetch(`/api/fabrics/${f.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isPublished: !f.isPublished }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update visibility.');
      onFabricUpdated(data.fabric);
      onNotify(`${f.sku} is now ${data.fabric.isPublished ? 'Published' : 'Hidden'}.`);
      onCatalogChanged?.();
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setSavingId(null);
    }
  };

  const handleToggleStock = async (f: AdminFabric) => {
    setSavingId(f.id);
    try {
      const targetStatus = f.lowStockManual ? 'in_stock' : 'low';
      const res = await authFetch(`/api/fabrics/${f.id}/stock-toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ status: targetStatus }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not toggle low-stock flag.');
      onFabricUpdated(data.fabric);
      if (targetStatus === 'in_stock' && data.physicallyLow) {
        onNotify(`${f.sku} manual flag cleared, but roll is still Under ${LOW_STOCK_THRESHOLD_METERS}m — use Restock to add meters.`);
      } else {
        onNotify(
          `${f.sku} ${targetStatus === 'low' ? 'Flagged Low' : 'manual flag cleared'} (meters preserved).`
        );
      }
      onCatalogChanged?.();
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setSavingId(null);
    }
  };

  const handleDeleteFabric = async (f: AdminFabric) => {
    setDeletingId(f.id);
    try {
      const res = await authFetch(`/api/fabrics/${f.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not delete fabric.');
      setConfirmDeleteId(null);
      onFabricDeleted?.(f.id);
      onNotify(`Removed ${f.sku} (${f.name}) from catalog.`);
      onCatalogChanged?.();
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setDeletingId(null);
    }
  };

  const handleAddFabric = async (e: React.FormEvent) => {
    e.preventDefault();
    if (duplicateSkuMatch) {
      setAddError(`SKU ${duplicateSkuMatch.sku} already exists (${duplicateSkuMatch.name}). Edit it in the catalog instead.`);
      return;
    }
    setAddError(null);
    setAddBusy(true);
    try {
      const res = await authFetch('/api/fabrics', {
        method: 'POST',
        body: JSON.stringify({
          name: newName,
          sku: newSku,
          category: newCategory,
          rollWidthCm: Number(newWidth),
          retailPriceKes: Number(newRetail),
          wholesaleTiers: {
            tier1_1_4: Number(newW1),
            tier2_5_14: Number(newW2),
            tier3_15_plus: Number(newW3),
          },
          rollLengthM: Number(newRollLen),
          rollCount: Number(newRollCount),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not add curtain.');
      onFabricUpdated(data.fabric);
      setShowAdd(false);
      setNewName('');
      setNewSku('');
      onNotify(`Added ${data.fabric.sku} with ${data.rollsCreated} rolls.`);
      onCatalogChanged?.();
    } catch (err) {
      setAddError((err as Error).message);
    } finally {
      setAddBusy(false);
    }
  };

  const categoryTabs: Array<{ id: string; label: string; count: number }> = [
    { id: 'all', label: 'All Products', count: catalogStats.all },
    { id: 'main_curtain', label: 'Main Curtains', count: catalogStats.main_curtain },
    { id: 'sheer', label: 'Sheers', count: catalogStats.sheer },
    { id: 'blackout_lining', label: 'Blackout Lining', count: catalogStats.blackout_lining },
    { id: 'blinds', label: 'Blinds', count: catalogStats.blinds },
  ];

  return (
    <div role="tabpanel" aria-label="Fabrics and Media" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
            Fabrics &amp; Prices
          </h2>
          <p className="text-xs text-[var(--ink-muted)] mt-0.5 tabular-nums">
            {catalogStats.all} catalog products · {catalogStats.published} published · {catalogStats.withPhoto}/{catalogStats.all} real swatch photos uploaded
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setAddError(null);
            setShowAdd(true);
          }}
          className="min-h-[44px] sm:min-h-[38px] px-4 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" />
          Add New Curtain
        </button>
      </div>

      {/* Category tabs with exact counts */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {categoryTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setCategory(tab.id)}
            className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer tabular-nums ${
              category === tab.id
                ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)]'
                : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] border border-[var(--border-hairline)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <span>{tab.label}</span>
            <span className={category === tab.id ? 'opacity-80' : 'text-[var(--ink-muted)]'}>
              ({tab.count})
            </span>
          </button>
        ))}
      </div>

      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search SKU, curtain name, or type..."
            className="w-full min-h-[44px] sm:min-h-[38px] pl-9 pr-3 py-2 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
          />
        </div>
        <select
          aria-label="Sort fabrics"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as SortKey)}
          className="min-h-[44px] sm:min-h-[38px] px-3 py-2 text-xs font-medium rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-[var(--ink-primary)]"
        >
          <option value="category_sku">Sort: Category &amp; SKU</option>
          <option value="price_asc">Sort: Retail Price (Low–High)</option>
          <option value="price_desc">Sort: Retail Price (High–Low)</option>
          <option value="stock_asc">Sort: Lowest Stock First</option>
          <option value="missing_photo">Sort: Missing Photos First</option>
        </select>
      </div>

      {loading && fabrics.length === 0 ? (
        <div className="space-y-3" aria-busy="true">
          {[1, 2, 3].map((i) => <div key={i} className="h-28 rounded-xl bg-[var(--bg-linen)] animate-pulse" />)}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 text-center">
          <p className="font-serif-editorial text-lg text-[var(--ink-primary)]">No fabrics match this filter</p>
          <p className="text-xs text-[var(--ink-muted)] mt-1">Clear search or switch category tabs above.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((f) => {
            const d = getDraft(f);
            const dirty = isDirty(f);
            const stockState = getFabricLowStockState(f, f.rolls ?? [], LOW_STOCK_THRESHOLD_METERS);
            const restockLabel = stockState.physicallyLow ? 'Restock SKU' : 'Rolls';
            const hasPhoto = Boolean(f.media?.uploadedPhotoUrl);
            const isConfirmingDelete = confirmDeleteId === f.id;
            return (
              <article
                key={f.id}
                className={`rounded-xl border p-4 space-y-3 transition-colors ${
                  dirty
                    ? 'border-[var(--accent-brass)] bg-[var(--accent-brass-soft)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-linen)]'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={() => setPhotoFabric(f)}
                      title={hasPhoto ? 'Change swatch photo' : 'Upload swatch photo'}
                      className="w-11 h-11 rounded-lg border border-[var(--border-strong)] shrink-0 overflow-hidden cursor-pointer relative group"
                      style={
                        hasPhoto
                          ? undefined
                          : {
                              background: `linear-gradient(145deg, ${f.media?.swatchHex || '#6E6256'}, ${f.media?.secondaryHex || '#3D312A'})`,
                            }
                      }
                    >
                      {hasPhoto && (
                        <img
                          src={f.media.uploadedPhotoUrl}
                          alt={f.name}
                          className="w-full h-full object-cover"
                        />
                      )}
                    </button>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                        <span className="font-mono-code font-bold text-[var(--ink-primary)]">{f.sku}</span>
                        <span className="px-1.5 py-0.5 rounded bg-[var(--bg-stone-elevated)] border border-[var(--border-hairline)] text-[11px] font-medium text-[var(--ink-secondary)]">
                          {CATEGORY_LABELS[f.category]}
                        </span>
                        <span className="text-[var(--ink-muted)]">{f.rollWidthCm}cm</span>
                        <span className="text-[var(--ink-muted)] tabular-nums">
                          {(f.rolls ?? []).length} roll{(f.rolls ?? []).length === 1 ? '' : 's'} · {(f.totalUnreservedMeters ?? f.totalAvailableMeters ?? 0).toFixed(1)}m avail
                        </span>
                        {stockState.physicallyLow ? (
                          <span className="font-semibold text-[var(--status-crimson)]">
                            Low Stock (&lt;{LOW_STOCK_THRESHOLD_METERS}m in lot)
                          </span>
                        ) : stockState.remnantRolls.length > 0 ? (
                          <span className="text-[var(--ink-secondary)]">
                            {stockState.remnantRolls.length} remnant bolt{stockState.remnantRolls.length === 1 ? '' : 's'} (in stock)
                          </span>
                        ) : null}
                        {stockState.flaggedLow && (
                          <span className="font-semibold text-[var(--status-amber)]">Flagged Low (Manual)</span>
                        )}
                        <span className={hasPhoto ? 'text-[var(--cta-emerald)]' : 'text-[var(--ink-muted)]'}>
                          {hasPhoto ? 'Photo ready' : 'Swatch only'}
                        </span>
                        {dirty && <span className="font-semibold text-[var(--accent-brass-hover)]">Unsaved changes</span>}
                      </div>
                      <p className="text-base font-semibold text-[var(--ink-primary)] truncate mt-0.5">{f.name}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={savingId === f.id}
                      onClick={() => handleTogglePublished(f)}
                      className={`min-h-[44px] sm:min-h-[34px] px-3 rounded-lg text-xs font-semibold border inline-flex items-center gap-1 cursor-pointer ${
                        f.isPublished
                          ? 'border-[var(--cta-emerald)]/50 text-[var(--cta-emerald)] bg-[var(--bg-alabaster)]'
                          : 'border-[var(--border-strong)] text-[var(--ink-muted)] bg-[var(--bg-alabaster)]'
                      }`}
                    >
                      {f.isPublished ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      {f.isPublished ? 'Published' : 'Hidden'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRestockFabricId(f.id)}
                      className={`min-h-[44px] sm:min-h-[34px] px-3 rounded-lg text-xs font-semibold border inline-flex items-center gap-1 cursor-pointer ${
                        stockState.physicallyLow
                          ? 'border-[var(--status-crimson)] text-[var(--status-crimson)] bg-[var(--status-crimson-bg)]'
                          : 'border-[var(--border-strong)] text-[var(--ink-secondary)] bg-[var(--bg-alabaster)] hover:bg-[var(--bg-stone-elevated)]'
                      }`}
                    >
                      <PackagePlus className="w-3.5 h-3.5" />
                      {restockLabel}
                    </button>
                    <button
                      type="button"
                      disabled={savingId === f.id}
                      onClick={() => handleToggleStock(f)}
                      title={
                        stockState.flaggedLow
                          ? 'Clear manual low-stock flag'
                          : 'Manually flag this fabric low without changing roll meters'
                      }
                      className={`min-h-[44px] sm:min-h-[34px] px-3 rounded-lg text-xs font-semibold border cursor-pointer ${
                        stockState.flaggedLow
                          ? 'border-[var(--status-amber)] text-[var(--status-amber)] bg-[var(--bg-alabaster)]'
                          : 'border-[var(--border-strong)] text-[var(--ink-secondary)] bg-[var(--bg-alabaster)]'
                      }`}
                    >
                      {stockState.flaggedLow ? 'Unflag Low' : 'Flag Low'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPhotoFabric(f)}
                      className="min-h-[44px] sm:min-h-[34px] px-3 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ImagePlus className="w-3.5 h-3.5" />
                      {hasPhoto ? 'Change Photo' : 'Photo'}
                    </button>

                    {!isConfirmingDelete ? (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(f.id)}
                        title={`Delete ${f.sku}`}
                        aria-label={`Delete ${f.sku}`}
                        className="min-h-[44px] sm:min-h-[34px] px-2.5 rounded-lg text-xs font-semibold border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--status-crimson)] hover:border-[var(--status-crimson)]/40 bg-[var(--bg-alabaster)] inline-flex items-center cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={deletingId === f.id}
                          onClick={() => handleDeleteFabric(f)}
                          className="min-h-[44px] sm:min-h-[34px] px-2.5 rounded-lg text-xs font-semibold bg-[var(--status-crimson)] text-white cursor-pointer disabled:opacity-50"
                        >
                          {deletingId === f.id ? 'Removing...' : 'Confirm Delete'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[44px] sm:min-h-[34px] px-2 rounded-lg text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 items-end">
                  <label className="text-[11px] font-medium text-[var(--ink-muted)]">
                    Retail (KES/m)
                    <input
                      type="number"
                      min={100}
                      value={d.retailPriceKes}
                      onChange={(e) => updateDraft(f, { retailPriceKes: e.target.value })}
                      className="mt-1 w-full min-h-[44px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] tabular-nums"
                    />
                  </label>
                  <label className="text-[11px] font-medium text-[var(--ink-muted)]">
                    B2B 1–4 Rolls
                    <input
                      type="number"
                      min={100}
                      value={d.tier1}
                      onChange={(e) => updateDraft(f, { tier1: e.target.value })}
                      className="mt-1 w-full min-h-[44px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] tabular-nums"
                    />
                  </label>
                  <label className="text-[11px] font-medium text-[var(--ink-muted)]">
                    B2B 5–14 Rolls
                    <input
                      type="number"
                      min={100}
                      value={d.tier2}
                      onChange={(e) => updateDraft(f, { tier2: e.target.value })}
                      className="mt-1 w-full min-h-[44px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] tabular-nums"
                    />
                  </label>
                  <label className="text-[11px] font-medium text-[var(--ink-muted)]">
                    B2B 15+ Rolls
                    <input
                      type="number"
                      min={100}
                      value={d.tier3}
                      onChange={(e) => updateDraft(f, { tier3: e.target.value })}
                      className="mt-1 w-full min-h-[44px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] tabular-nums"
                    />
                  </label>
                  <label className="text-[11px] font-medium text-[var(--ink-muted)]">
                    Roll Length (m)
                    <input
                      type="number"
                      min={5}
                      max={200}
                      value={d.rollLengthM}
                      onChange={(e) => updateDraft(f, { rollLengthM: e.target.value })}
                      className="mt-1 w-full min-h-[44px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] tabular-nums"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={!dirty || savingId === f.id}
                    onClick={() => handleSaveRow(f)}
                    className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] disabled:opacity-40 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {savingId === f.id ? 'Saving...' : 'Save'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ShowroomMediaPanel
        heroImageUrl={heroImageUrl}
        gallery={gallery}
        onUpdated={(msg) => {
          onNotify(msg);
          onCatalogChanged?.();
        }}
      />

      <AdminModal
        open={Boolean(photoFabric)}
        onClose={() => setPhotoFabric(null)}
        title={photoFabric ? `Photo Studio — ${photoFabric.sku}` : 'Fabric Photos'}
        subtitle={photoFabric ? `${photoFabric.name} · 4:5 cards & 4:3 Lookbook` : undefined}
      >
        {photoFabric && (
          <FabricPhotoStudio
            fabric={fabrics.find((x) => x.id === photoFabric.id) ?? photoFabric}
            onNotify={onNotify}
            onMediaUpdated={(nextMedia, msg) => {
              const updated = {
                ...(fabrics.find((x) => x.id === photoFabric.id) ?? photoFabric),
                media: nextMedia,
              };
              onFabricUpdated(updated);
              setPhotoFabric(updated);
              onNotify(msg);
              onCatalogChanged?.();
            }}
          />
        )}
      </AdminModal>

      <RestockRollsModal
        fabric={restockFabricId ? fabrics.find((x) => x.id === restockFabricId) ?? null : null}
        onClose={() => setRestockFabricId(null)}
        onFabricUpdated={(updated) => {
          onFabricUpdated(updated);
          onCatalogChanged?.();
        }}
        onNotify={onNotify}
      />

      <AdminModal open={showAdd} onClose={() => setShowAdd(false)} title="Add New Curtain" subtitle="Adds fabric and initial warehouse rolls.">
        <form onSubmit={handleAddFabric} className="space-y-3">
          {addError && <p role="alert" className="text-xs text-[var(--status-crimson)]">{addError}</p>}
          {duplicateSkuMatch && !addError && (
            <p role="alert" className="text-xs text-[var(--status-amber)] bg-[var(--bg-linen)] border border-[var(--status-amber)]/40 rounded-lg px-3 py-2">
              SKU <span className="font-mono-code font-semibold">{duplicateSkuMatch.sku}</span> already exists ({duplicateSkuMatch.name}). Use a unique SKU or edit that item directly.
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              Name
              <input required value={newName} onChange={(e) => setNewName(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-sm" />
            </label>
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              SKU
              <input required value={newSku} onChange={(e) => setNewSku(e.target.value)} placeholder="TRK-501" className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-sm font-mono-code" />
            </label>
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              Category
              <select value={newCategory} onChange={(e) => setNewCategory(e.target.value as Fabric['category'])} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-sm">
                <option value="main_curtain">Main Curtain</option>
                <option value="sheer">Sheer</option>
                <option value="blackout_lining">Blackout Lining</option>
                <option value="blinds">Blinds</option>
              </select>
            </label>
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              Roll Width (cm)
              <select value={newWidth} onChange={(e) => setNewWidth(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-sm">
                <option value="280">280 cm</option>
                <option value="140">140 cm</option>
                <option value="300">300 cm</option>
              </select>
            </label>
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              Retail (KES/m)
              <input type="number" min={100} required value={newRetail} onChange={(e) => setNewRetail(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-sm" />
            </label>
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              Wholesale 1–4 Rolls
              <input type="number" min={100} required value={newW1} onChange={(e) => setNewW1(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-sm" />
            </label>
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              Wholesale 5–14 Rolls
              <input type="number" min={100} required value={newW2} onChange={(e) => setNewW2(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-sm" />
            </label>
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              Wholesale 15+ Rolls
              <input type="number" min={100} required value={newW3} onChange={(e) => setNewW3(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-sm" />
            </label>
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              Roll Length (m)
              <input type="number" min={5} max={200} required value={newRollLen} onChange={(e) => setNewRollLen(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-sm" />
            </label>
            <label className="text-xs font-medium text-[var(--ink-secondary)]">
              Initial Roll Count
              <input type="number" min={1} max={50} required value={newRollCount} onChange={(e) => setNewRollCount(e.target.value)} className="mt-1 w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] text-sm" />
            </label>
          </div>
          <button
            type="submit"
            disabled={addBusy || Boolean(duplicateSkuMatch)}
            className="w-full min-h-[44px] rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] disabled:opacity-50 cursor-pointer"
          >
            {addBusy ? 'Creating...' : 'Create Curtain'}
          </button>
        </form>
      </AdminModal>
    </div>
  );
}
