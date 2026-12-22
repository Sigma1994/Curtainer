import React, { useCallback, useEffect, useState } from 'react';
import { CalendarCheck, LogOut, MessageCircle, PhoneCall } from 'lucide-react';
import type { Lead } from '../../lib/db/types.ts';
import { authFetch } from '../../lib/firebase.ts';
import { formatKes } from '../../lib/router.ts';

interface StaffDeskViewProps {
  enabled: boolean;
  onSignOut?: () => void | Promise<void>;
  onNavigateHome: () => void;
}

function leadStatusLabel(status: Lead['status']): string {
  if (status === 'called' || status === 'contacted') return 'Called';
  if (status === 'booked' || status === 'visit_booked') return 'Booked';
  if (status === 'converted') return 'Converted';
  return 'Needs Follow-Up';
}

function getWindowCount(lead: Lead): number {
  const snap = lead.estimatorSnapshot as { windows?: unknown[]; windowCount?: number } | undefined;
  if (Array.isArray(snap?.windows)) return snap.windows.length;
  if (typeof snap?.windowCount === 'number' && Number.isFinite(snap.windowCount)) return snap.windowCount;
  return 0;
}

export function StaffDeskView({ enabled, onSignOut, onNavigateHome }: StaffDeskViewProps) {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const loadLeads = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/staff/leads');
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not load customer inquiries.');
        return;
      }
      setLeads(Array.isArray(data.leads) ? data.leads : []);
    } catch (err) {
      setError((err as Error).message || 'Network error.');
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    loadLeads();
  }, [loadLeads]);

  const updateStatus = async (leadId: string, status: 'called' | 'booked') => {
    setUpdatingId(leadId);
    setError(null);
    try {
      const res = await authFetch(`/api/staff/leads/${leadId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not update status.');
        return;
      }
      setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, status: data.lead.status } : l)));
    } finally {
      setUpdatingId(null);
    }
  };

  if (!enabled) {
    return (
      <div className="max-w-lg mx-auto px-4 py-16">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 text-center space-y-4">
          <h1 className="font-serif-editorial text-3xl font-semibold text-[var(--ink-primary)]">
            Staff Desk Turned Off
          </h1>
          <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
            Staff Desk is turned off in Shop Settings. Inquiries go straight to the shop WhatsApp and Owner&apos;s Orders &amp; Quotes view.
          </p>
          <button
            type="button"
            onClick={onNavigateHome}
            className="px-5 py-2.5 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] cursor-pointer"
          >
            Back to Storefront
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
        <div>
          <p className="text-xs font-medium text-[var(--accent-brass-hover)]">Team Follow-Up List</p>
          <h1 className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
            Needs Follow-Up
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

      {error && (
        <div className="px-4 py-3 rounded-lg bg-[var(--status-crimson-bg)] text-[var(--status-crimson)] text-sm font-medium">
          {error}
        </div>
      )}

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
          ))}
        </div>
      ) : leads.length === 0 ? (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 text-center text-sm text-[var(--ink-secondary)]">
          No customer inquiries waiting for follow-up.
        </div>
      ) : (
        <div className="space-y-3">
          {leads.map((lead) => {
            const winCount = getWindowCount(lead);
            const waDigits = lead.customerPhone.replace(/\D/g, '');
            const waMsg = encodeURIComponent(
              `Hello ${lead.customerName || 'there'}, following up on your curtain quote ${lead.leadCode} from Al-Noor Atelier.`
            );
            return (
              <div
                key={lead.id}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <span className="font-mono-code font-bold text-[var(--ink-primary)]">{lead.leadCode}</span>
                    <span className="text-[var(--ink-secondary)]">{leadStatusLabel(lead.status)}</span>
                    {lead.estate && <span className="text-[var(--ink-muted)]">{lead.estate}</span>}
                  </div>
                  <p className="text-base font-semibold text-[var(--ink-primary)]">
                    {lead.customerName || 'Customer Inquiry'}
                  </p>
                  <p className="text-xs font-mono-code text-[var(--ink-secondary)]">
                    +{lead.customerPhone}
                    {winCount > 0 ? ` | ${winCount} window${winCount === 1 ? '' : 's'}` : ''}
                    {` | Est. ${formatKes(lead.estMinKes)} to ${formatKes(lead.estMaxKes)}`}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={updatingId === lead.id}
                    onClick={() => updateStatus(lead.id, 'called')}
                    className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <PhoneCall className="w-3.5 h-3.5" />
                    Mark Called
                  </button>
                  <button
                    type="button"
                    disabled={updatingId === lead.id}
                    onClick={() => updateStatus(lead.id, 'booked')}
                    className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <CalendarCheck className="w-3.5 h-3.5" />
                    Mark Booked
                  </button>
                  <a
                    href={`https://wa.me/${waDigits}?text=${waMsg}`}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center gap-1.5"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    Open WhatsApp
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
