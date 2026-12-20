import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, KeyRound, Plus, RefreshCw, ShieldAlert, UserCheck, X } from 'lucide-react';
import type { PublicDealerView } from '../../lib/wholesale.ts';
import type { DealerAccessMode } from '../../lib/db/types.ts';
import { formatKes } from '../../lib/router.ts';

interface DealersTotals {
  totalCount: number;
  activeCount: number;
  suspendedCount: number;
  passwordEnabledCount: number;
  totalCreditLimitKes: number;
  totalCreditUsedKes: number;
  totalCreditRemainingKes: number;
}

interface DealersManagerTabProps {
  token: string;
  onUnauthorized: () => void;
  onDataChanged?: () => void;
}

function generateTempPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const arr = new Uint8Array(12);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(arr, (b) => chars[b % chars.length]).join('');
}

const ACCESS_LABELS: Record<DealerAccessMode, string> = {
  both: 'OTP & Password',
  password: 'Password only',
  otp: 'SMS OTP only',
};

export function DealersManagerTab({ token, onUnauthorized, onDataChanged }: DealersManagerTabProps) {
  const [dealers, setDealers] = useState<PublicDealerView[]>([]);
  const [totals, setTotals] = useState<DealersTotals | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');

  // Create dealer form
  const [createOpen, setCreateOpen] = useState(false);
  const [fullName, setFullName] = useState('');
  const [companyOrTown, setCompanyOrTown] = useState('');
  const [phone, setPhone] = useState('');
  const [creditLimitKes, setCreditLimitKes] = useState('250000');
  const [accessMode, setAccessMode] = useState<DealerAccessMode>('both');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [issuedCredentials, setIssuedCredentials] = useState<{ phone: string; password: string; name: string } | null>(null);
  const [copiedCred, setCopiedCred] = useState(false);

  // Edit modal
  const [editing, setEditing] = useState<PublicDealerView | null>(null);
  const [editName, setEditName] = useState('');
  const [editCompany, setEditCompany] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editCreditLimit, setEditCreditLimit] = useState('');
  const [editCreditUsed, setEditCreditUsed] = useState('');
  const [editAccessMode, setEditAccessMode] = useState<DealerAccessMode>('both');
  const [savingEdit, setSavingEdit] = useState(false);

  // Reset password modal
  const [pwTarget, setPwTarget] = useState<PublicDealerView | null>(null);
  const [newDealerPw, setNewDealerPw] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  const loadDealers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/executive/dealers', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'Could not load wholesale dealers.');
        return;
      }
      setDealers(d.dealers ?? []);
      setTotals(d.totals ?? null);
    } catch {
      setError('Network error loading dealers.');
    } finally {
      setLoading(false);
    }
  }, [token, onUnauthorized]);

  useEffect(() => {
    loadDealers();
  }, [loadDealers]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setIssuedCredentials(null);
    setCreating(true);
    try {
      const res = await fetch('/api/executive/dealers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          fullName,
          companyOrTown,
          phone,
          creditLimitKes: Number(creditLimitKes),
          accessMode,
          password: password || undefined,
        }),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'Could not add dealer.');
        return;
      }
      setDealers(d.dealers);
      setTotals(d.totals);
      if (password) {
        setIssuedCredentials({ phone: d.dealer.phone, password, name: d.dealer.fullName });
      }
      setNotice(`Dealer account created for ${d.dealer.fullName} (${d.dealer.companyOrTown}).`);
      setFullName('');
      setCompanyOrTown('');
      setPhone('');
      setCreditLimitKes('250000');
      setAccessMode('both');
      setPassword('');
      setCreateOpen(false);
      onDataChanged?.();
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (dealer: PublicDealerView) => {
    setEditing(dealer);
    setEditName(dealer.fullName);
    setEditCompany(dealer.companyOrTown ?? '');
    setEditPhone(dealer.phone);
    setEditCreditLimit(String(dealer.creditLimitKes));
    setEditCreditUsed(String(dealer.creditUsedKes));
    setEditAccessMode(dealer.accessMode);
    setError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSavingEdit(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/executive/dealers/${editing.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          fullName: editName,
          companyOrTown: editCompany,
          phone: editPhone,
          creditLimitKes: Number(editCreditLimit),
          creditUsedKes: Number(editCreditUsed),
          accessMode: editAccessMode,
        }),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'Could not update dealer.');
        return;
      }
      setDealers(d.dealers);
      setTotals(d.totals);
      setNotice(`Updated ${d.dealer.fullName}.`);
      setEditing(null);
      onDataChanged?.();
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleActive = async (dealer: PublicDealerView) => {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/executive/dealers/${dealer.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ isActive: !dealer.isActive }),
    });
    if (res.status === 401) {
      onUnauthorized();
      return;
    }
    const d = await res.json();
    if (!res.ok) {
      setError(d.error || 'Could not update status.');
      return;
    }
    setDealers(d.dealers);
    setTotals(d.totals);
    setNotice(`${d.dealer.fullName} is now ${d.dealer.isActive ? 'active' : 'suspended'}.`);
    onDataChanged?.();
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pwTarget) return;
    setSavingPw(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/executive/dealers/${pwTarget.id}/reset-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ password: newDealerPw }),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'Could not update password.');
        return;
      }
      setDealers(d.dealers);
      setTotals(d.totals);
      setIssuedCredentials({ phone: d.dealer.phone, password: newDealerPw, name: d.dealer.fullName });
      setNotice(`Password updated for ${d.dealer.fullName}. Share it securely via the copy box below.`);
      setPwTarget(null);
      setNewDealerPw('');
    } finally {
      setSavingPw(false);
    }
  };

  const filteredDealers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return dealers.filter((d) => {
      if (statusFilter === 'active' && !d.isActive) return false;
      if (statusFilter === 'suspended' && d.isActive) return false;
      if (!q) return true;
      return (
        d.fullName.toLowerCase().includes(q) ||
        (d.companyOrTown?.toLowerCase().includes(q) ?? false) ||
        d.phone.toLowerCase().includes(q)
      );
    });
  }, [dealers, search, statusFilter]);

  const copyCredentials = async () => {
    if (!issuedCredentials) return;
    try {
      await navigator.clipboard.writeText(
        `Al-Noor Trade B2B Portal (/wholesale)\nPhone: ${issuedCredentials.phone}\nPassword: ${issuedCredentials.password}`
      );
      setCopiedCred(true);
      setTimeout(() => setCopiedCred(false), 1800);
    } catch {
      // clipboard blocked
    }
  };

  return (
    <div className="space-y-6">
      {/* Dealer Totals */}
      {totals && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="border border-[var(--border-hairline)] bg-[var(--bg-linen)] rounded-xl p-5">
            <p className="text-xs text-[var(--ink-muted)]">Registered Dealers</p>
            <p className="mt-2 font-mono-code text-2xl font-semibold tabular-nums">{totals.totalCount}</p>
            <p className="mt-1 text-xs text-[var(--ink-secondary)] tabular-nums">
              {totals.activeCount} active · {totals.suspendedCount} suspended
            </p>
          </div>
          <div className="border border-[var(--border-hairline)] bg-[var(--bg-linen)] rounded-xl p-5">
            <p className="text-xs text-[var(--ink-muted)]">Password Access Enabled</p>
            <p className="mt-2 font-mono-code text-2xl font-semibold tabular-nums">{totals.passwordEnabledCount}</p>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">Of {totals.totalCount} B2B accounts</p>
          </div>
          <div className="border border-[var(--border-hairline)] bg-[var(--bg-linen)] rounded-xl p-5">
            <p className="text-xs text-[var(--ink-muted)]">Combined Credit Limit</p>
            <p className="mt-2 font-mono-code text-2xl font-semibold tabular-nums">{formatKes(totals.totalCreditLimitKes)}</p>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">14-day dealer facilities</p>
          </div>
          <div className="border border-[var(--border-hairline)] bg-[var(--bg-linen)] rounded-xl p-5">
            <p className="text-xs text-[var(--ink-muted)]">Credit Used / Remaining</p>
            <p className="mt-2 font-mono-code text-2xl font-semibold tabular-nums">{formatKes(totals.totalCreditUsedKes)}</p>
            <p className="mt-1 text-xs text-[var(--ink-secondary)] tabular-nums">
              {formatKes(totals.totalCreditRemainingKes)} available
            </p>
          </div>
        </div>
      )}

      {/* One-time issued credentials notice */}
      {issuedCredentials && (
        <div className="border border-[var(--accent-brass)] bg-[var(--accent-brass-soft)] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1 text-xs text-[var(--ink-primary)]">
            <p className="font-semibold">Credentials issued for {issuedCredentials.name} (shown once — copy now)</p>
            <p className="font-mono-code tabular-nums">
              Phone: {issuedCredentials.phone} · Password: {issuedCredentials.password}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={copyCredentials}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--ink-primary)] text-[var(--ink-on-dark)] text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              {copiedCred ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCred ? 'Copied' : 'Copy Details'}
            </button>
            <button
              type="button"
              onClick={() => setIssuedCredentials(null)}
              className="p-1.5 text-[var(--ink-secondary)] cursor-pointer"
              aria-label="Dismiss credentials"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="text-xs font-medium text-[var(--status-crimson)] bg-[var(--status-crimson-bg)] px-4 py-2.5 rounded-lg">
          {error}
        </div>
      )}
      {notice && (
        <div className="text-xs font-medium text-[var(--cta-emerald)] bg-[var(--cta-emerald-soft)] px-4 py-2.5 rounded-lg flex items-center justify-between">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Create Dealer Panel */}
      {createOpen && (
        <form onSubmit={handleCreate} className="border border-[var(--border-strong)] bg-[var(--bg-linen)] rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-serif-editorial text-2xl font-semibold">Add Wholesale Dealer</h3>
              <p className="text-xs text-[var(--ink-secondary)] mt-0.5">
                Provision a trade account, set a 14-day credit limit, and choose SMS OTP, Password, or both.
              </p>
            </div>
            <button type="button" onClick={() => setCreateOpen(false)} className="p-1 text-[var(--ink-muted)] cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Contact Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Samuel Kiptoo"
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Company & Town</label>
              <input
                type="text"
                required
                value={companyOrTown}
                onChange={(e) => setCompanyOrTown(e.target.value)}
                placeholder="e.g. Rift Valley Drapes — Nakuru"
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Mobile (+254 / +256)</label>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+254712345678"
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm font-mono-code"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">14-Day Credit Limit (KES)</label>
              <input
                type="number"
                min={0}
                required
                value={creditLimitKes}
                onChange={(e) => setCreditLimitKes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm font-mono-code tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Sign-In Method</label>
              <select
                value={accessMode}
                onChange={(e) => setAccessMode(e.target.value as DealerAccessMode)}
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm"
              >
                <option value="both">SMS OTP & Password</option>
                <option value="password">Password only</option>
                <option value="otp">SMS OTP only</option>
              </select>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                  Initial Password {accessMode === 'password' ? '(required)' : '(optional)'}
                </label>
                <button
                  type="button"
                  onClick={() => setPassword(generateTempPassword())}
                  className="text-[11px] font-medium text-[var(--accent-brass-hover)] hover:underline cursor-pointer"
                >
                  Generate
                </button>
              </div>
              <input
                type="text"
                required={accessMode === 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="8+ characters"
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm font-mono-code"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="px-3.5 py-2 rounded-lg border border-[var(--border-hairline)] text-xs cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="px-4 py-2 rounded-lg bg-[var(--ink-primary)] text-[var(--ink-on-dark)] text-xs font-semibold cursor-pointer disabled:opacity-60"
            >
              {creating ? 'Creating...' : 'Create Dealer Account'}
            </button>
          </div>
        </form>
      )}

      {/* Dealers Table */}
      <section className="border border-[var(--border-hairline)] rounded-xl bg-white/80 p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
              B2B Wholesale Dealers
            </h2>
            <p className="text-xs text-[var(--ink-secondary)]">
              Manage portal access, issue or reset dealer passwords, and adjust 14-day credit limits.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, company, phone..."
              className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-xs"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'suspended')}
              className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-xs"
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
            </select>
            <button
              type="button"
              onClick={loadDealers}
              aria-label="Refresh dealers"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => {
                setCreateOpen(true);
                setError(null);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--cta-emerald)] text-white text-xs font-semibold hover:bg-[var(--cta-emerald-hover)] cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Dealer
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] text-xs text-[var(--ink-muted)]">
                <th className="py-2.5 pr-4 font-medium">Dealer / Company</th>
                <th className="py-2.5 px-3 font-medium">Phone</th>
                <th className="py-2.5 px-3 font-medium">Sign-In</th>
                <th className="py-2.5 px-3 font-medium text-right">Credit Used / Limit</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 pl-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {loading && dealers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-xs text-[var(--ink-muted)]">
                    Loading dealers...
                  </td>
                </tr>
              ) : filteredDealers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-xs text-[var(--ink-muted)]">
                    No dealers match your search filter.
                  </td>
                </tr>
              ) : (
                filteredDealers.map((d) => (
                  <tr key={d.id} className="hover:bg-[var(--bg-linen)]/60">
                    <td className="py-3 pr-4">
                      <p className="font-medium text-[var(--ink-primary)]">{d.fullName}</p>
                      <p className="text-xs text-[var(--ink-muted)]">
                        {d.companyOrTown} · {d.orderCount} order(s)
                      </p>
                    </td>
                    <td className="py-3 px-3 font-mono-code text-xs tabular-nums">{d.phone}</td>
                    <td className="py-3 px-3 text-xs text-[var(--ink-secondary)]">
                      {ACCESS_LABELS[d.accessMode]}
                      <span className="block text-[11px] text-[var(--ink-muted)]">
                        {d.hasPassword ? 'Password set' : 'No password set'}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right font-mono-code text-xs tabular-nums">
                      <p>{formatKes(d.creditUsedKes)} / {formatKes(d.creditLimitKes)}</p>
                      <p className="text-[11px] text-[var(--ink-muted)]">{formatKes(d.remainingCreditKes)} left</p>
                    </td>
                    <td className="py-3 px-3 text-xs font-medium whitespace-nowrap">
                      {d.isActive ? (
                        <span className="text-[var(--cta-emerald)] inline-flex items-center gap-1">
                          <UserCheck className="w-3.5 h-3.5" />
                          Active
                        </span>
                      ) : (
                        <span className="text-[var(--status-crimson)] inline-flex items-center gap-1">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Suspended
                        </span>
                      )}
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => openEditModal(d)}
                        className="px-2.5 py-1 rounded border border-[var(--border-strong)] text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPwTarget(d);
                          setNewDealerPw(generateTempPassword());
                          setError(null);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-strong)] text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] cursor-pointer"
                      >
                        <KeyRound className="w-3 h-3" />
                        Password
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleActive(d)}
                        className={`px-2.5 py-1 rounded border text-xs cursor-pointer ${
                          d.isActive
                            ? 'border-[var(--status-crimson)]/40 text-[var(--status-crimson)] hover:bg-[var(--status-crimson-bg)]'
                            : 'border-[var(--cta-emerald)]/40 text-[var(--cta-emerald)] hover:bg-[var(--cta-emerald-soft)]'
                        }`}
                      >
                        {d.isActive ? 'Suspend' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Edit Dealer Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[var(--bg-alabaster)] border border-[var(--border-strong)] rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-serif-editorial text-2xl font-semibold">Edit Dealer Account</h3>
              <button type="button" onClick={() => setEditing(null)} className="p-1 text-[var(--ink-muted)] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Contact Name</label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Company & Town</label>
                <input
                  type="text"
                  required
                  value={editCompany}
                  onChange={(e) => setEditCompany(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Phone</label>
                <input
                  type="tel"
                  required
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm font-mono-code"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Credit Limit (KES)</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={editCreditLimit}
                    onChange={(e) => setEditCreditLimit(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm font-mono-code tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Credit Used (KES)</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={editCreditUsed}
                    onChange={(e) => setEditCreditUsed(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm font-mono-code tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Sign-In Method</label>
                <select
                  value={editAccessMode}
                  onChange={(e) => setEditAccessMode(e.target.value as DealerAccessMode)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm"
                >
                  <option value="both">SMS OTP & Password</option>
                  <option value="password">Password only</option>
                  <option value="otp">SMS OTP only</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="px-3.5 py-2 rounded-lg border border-[var(--border-hairline)] text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 rounded-lg bg-[var(--ink-primary)] text-[var(--ink-on-dark)] text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Set / Reset Dealer Password Modal */}
      {pwTarget && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-[var(--bg-alabaster)] border border-[var(--border-strong)] rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-serif-editorial text-2xl font-semibold">Set Dealer Password</h3>
              <button type="button" onClick={() => setPwTarget(null)} className="p-1 text-[var(--ink-muted)] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[var(--ink-secondary)]">
              Assign a new login password for <strong>{pwTarget.fullName}</strong> ({pwTarget.phone}). If this dealer was SMS OTP-only, password login will also be enabled.
            </p>
            <form onSubmit={handleResetPassword} className="space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">New Password (8+ chars)</label>
                  <button
                    type="button"
                    onClick={() => setNewDealerPw(generateTempPassword())}
                    className="text-[11px] font-medium text-[var(--accent-brass-hover)] hover:underline cursor-pointer"
                  >
                    Generate
                  </button>
                </div>
                <input
                  type="text"
                  required
                  value={newDealerPw}
                  onChange={(e) => setNewDealerPw(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-white text-sm font-mono-code"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPwTarget(null)}
                  className="px-3.5 py-2 rounded-lg border border-[var(--border-hairline)] text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPw}
                  className="px-4 py-2 rounded-lg bg-[var(--ink-primary)] text-[var(--ink-on-dark)] text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {savingPw ? 'Updating...' : 'Save Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
