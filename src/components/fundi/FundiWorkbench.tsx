import React, { useEffect, useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, Languages, Scissors } from 'lucide-react';
import type { Fabric, FabricRoll, Order, OrderItem, User } from '../../lib/db/types.ts';
import { authFetch } from '../../lib/firebase.ts';
import { PhotoUploadControl } from '../admin/PhotoUploadControl.tsx';
import { DeterministicQrSvg } from '../visuals/TextileArtwork.tsx';

type TicketDetails = OrderItem & {
  order?: Order;
  fabric?: Fabric;
  roll?: FabricRoll;
  fundi?: User;
};

export function FundiWorkbench({
  ticketId,
  onNavigate,
}: {
  ticketId: string;
  onNavigate: (to: string) => void;
}) {
  const [lang, setLang] = useState<'en' | 'sw'>('sw');
  const [ticket, setTicket] = useState<TicketDetails | null>(null);
  const [allTickets, setAllTickets] = useState<Array<{ ticketCode: string; windowLabel: string; fundiDone: boolean }>>([]);
  const [completing, setCompleting] = useState(false);
  const [proofPhotoUrl, setProofPhotoUrl] = useState<string>('');

  const loadTicket = async (code: string) => {
    const res = await authFetch(`/api/fundi/${encodeURIComponent(code)}`);
    if (!res.ok) return;
    const d = await res.json();
    setTicket(d.ticket);
    setAllTickets(d.allTickets || []);
  };

  useEffect(() => {
    loadTicket(ticketId);
  }, [ticketId]);

  const markDone = async () => {
    if (!ticket) return;
    setCompleting(true);
    try {
      await authFetch(`/api/fundi/${encodeURIComponent(ticket.ticketCode)}/complete`, {
        method: 'POST',
        body: JSON.stringify({ photoUrl: proofPhotoUrl || 'svg://tailoring-pleats' }),
      });
      await loadTicket(ticket.ticketCode);
    } finally {
      setCompleting(false);
    }
  };

  if (!ticket) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-12">
        <div className="h-64 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
      </div>
    );
  }

  const sw = lang === 'sw';

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      {/* Top Language & Ticket Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 overflow-x-auto">
          {allTickets.map((t) => (
            <button
              key={t.ticketCode}
              type="button"
              onClick={() => onNavigate(`/fundi/${t.ticketCode}`)}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono-code font-semibold border cursor-pointer ${
                t.ticketCode === ticket.ticketCode
                  ? 'bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]'
                  : 'bg-[var(--bg-linen)] border-[var(--border-hairline)] text-[var(--ink-secondary)]'
              }`}
            >
              {t.ticketCode} {t.fundiDone ? '✓' : ''}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setLang((l) => (l === 'en' ? 'sw' : 'en'))}
          className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--accent-brass-soft)] border border-[var(--accent-brass)] text-[var(--ink-primary)] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Languages className="w-4 h-4 text-[var(--accent-brass-hover)]" />
          {sw ? 'Switch to English' : 'Badili kwenda Kiswahili'}
        </button>
      </div>

      {/* Main Cut-Sheet Card */}
      <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-alabaster)] overflow-hidden shadow-[var(--shadow-ambient)]">
        <div className="bg-[var(--bg-espresso-dark)] text-[var(--ink-on-dark)] p-6 flex items-center justify-between gap-4">
          <div>
            <p className="font-mono-code text-xs text-[var(--accent-brass)]">
              {ticket.ticketCode} · {ticket.order?.orderCode ?? '#ORD-8821'}
            </p>
            <h1 className="mt-1 font-serif-editorial text-3xl font-semibold">
              {sw ? 'Karatasi ya Kukata & Kushona (QR)' : 'Tailoring QR Cut-Sheet'}
            </h1>
            <p className="mt-1 text-xs text-[var(--ink-on-dark-muted)]">
              {ticket.order?.estateOrTown} · {sw ? 'Fundi:' : 'Tailor:'} {ticket.fundi?.fullName ?? 'Juma Bakari'}
            </p>
          </div>
          <DeterministicQrSvg code={`${ticket.ticketCode}:${ticket.roll?.rollCode ?? 'ROLL'}`} />
        </div>

        <div className="p-6 space-y-5">
          {/* Critical Dye Lot Lock Warning */}
          <div className="rounded-xl bg-[var(--status-amber-bg)] border border-[var(--status-amber)]/40 p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-[var(--status-amber)] shrink-0 mt-0.5" />
            <div className="text-xs leading-relaxed">
              <p className="font-bold text-[var(--ink-primary)]">
                {sw
                  ? `USIKATE ROLL NYINGINE — Tumia Roll ${ticket.roll?.rollCode ?? 'TRK-104-R02'} (${ticket.roll?.dyeLot ?? 'LOT-26A'}) pekee!`
                  : `DO NOT CUT ANY OTHER ROLL — Use Roll ${ticket.roll?.rollCode ?? 'TRK-104-R02'} (${ticket.roll?.dyeLot ?? 'LOT-26A'}) only!`}
              </p>
              <p className="text-[var(--ink-secondary)] mt-0.5">
                {ticket.fabric?.sku} — {ticket.fabric?.name} ({ticket.fabric?.rollWidthCm}cm)
              </p>
            </div>
          </div>

          {/* Exact Cut & Drop Measurements */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3.5 rounded-xl bg-[var(--bg-linen)] border border-[var(--border-hairline)]">
              <span className="text-[var(--ink-muted)] block">{sw ? 'Dirisha / Chumba' : 'Window'}</span>
              <span className="font-semibold text-[var(--ink-primary)] mt-1 block">{ticket.windowLabel}</span>
            </div>
            <div className="p-3.5 rounded-xl bg-[var(--bg-linen)] border border-[var(--border-hairline)]">
              <span className="text-[var(--ink-muted)] block">{sw ? 'Upana × Urefu' : 'Width × Drop'}</span>
              <span className="font-mono-code text-sm font-bold tabular-nums mt-1 block">
                {ticket.widthCm} × {ticket.heightCm} cm
              </span>
            </div>
            <div className="p-3.5 rounded-xl bg-[var(--bg-linen)] border border-[var(--border-hairline)]">
              <span className="text-[var(--ink-muted)] block">{sw ? 'Mita za Kukata' : 'Meters Allocated'}</span>
              <span className="font-mono-code text-sm font-bold tabular-nums text-[var(--cta-emerald)] mt-1 block">
                {ticket.metersAllocated.toFixed(1)} m
              </span>
            </div>
            <div className="p-3.5 rounded-xl bg-[var(--bg-linen)] border border-[var(--border-hairline)]">
              <span className="text-[var(--ink-muted)] block">{sw ? 'Mtindo wa Marinda' : 'Pleat Style'}</span>
              <span className="font-semibold mt-1 block">
                {ticket.fullness}x {ticket.pleatStyle.replace('_', ' ')}
              </span>
            </div>
          </div>

          {/* Visual Seam & Fold Diagram */}
          <div className="rounded-xl bg-[var(--bg-linen)] border border-[var(--border-hairline)] p-4">
            <div className="flex items-center justify-between text-xs font-semibold mb-2">
              <span className="inline-flex items-center gap-1.5">
                <Scissors className="w-4 h-4 text-[var(--accent-brass-hover)]" />
                {sw ? 'Mchoro wa Marinda & Upindo (+35cm posho)' : 'Pleat & Hemming Diagram (+35cm fold allowance)'}
              </span>
              <span className="font-mono-code text-[var(--ink-muted)]">
                {ticket.includeSheer ? (sw ? '+ Sheer Ndani' : '+ Sheer Layer') : ''}
              </span>
            </div>
            <svg viewBox="0 0 420 90" className="w-full h-20 bg-[var(--bg-alabaster)] rounded border border-[var(--border-hairline)]">
              <line x1="20" y1="18" x2="400" y2="18" stroke="#B8925A" strokeWidth="3" />
              <path
                d="M 20 45 Q 45 22, 70 45 Q 95 68, 120 45 Q 145 22, 170 45 Q 195 68, 220 45 Q 245 22, 270 45 Q 295 68, 320 45 Q 345 22, 370 45 L 400 45"
                fill="none"
                stroke="#1C1917"
                strokeWidth="2.5"
              />
              <text x="20" y="80" fill="#57514B" fontSize="10" fontFamily="monospace">
                {sw
                  ? `KATA ${ticket.metersAllocated}m · Pinda chini 15cm · Pindo la juu ${ticket.pleatStyle}`
                  : `CUT ${ticket.metersAllocated}m · Bottom weighted hem 15cm · Top ${ticket.pleatStyle}`}
              </text>
            </svg>
          </div>

          {ticket.fundiDone ? (
            <div className="p-4 rounded-xl bg-[var(--cta-emerald-soft)] border border-[var(--cta-emerald)] flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--cta-emerald)]">
                <CheckCircle2 className="w-5 h-5" />
                {sw
                  ? 'Kazi Imekamilika — Picha Imepakiwa kwa Mteja!'
                  : 'Tailoring Complete — Proof Photo Uploaded to Client Tracker!'}
              </div>
              {ticket.order && (
                <button
                  type="button"
                  onClick={() => onNavigate(`/track/${ticket.order!.trackingToken}`)}
                  className="text-xs font-semibold text-[var(--cta-emerald)] underline cursor-pointer"
                >
                  {sw ? 'Tazama Tracker' : 'View Tracker'}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <PhotoUploadControl
                targetType="fundi"
                targetId={ticket.ticketCode}
                currentUrl={proofPhotoUrl || undefined}
                label={sw ? 'Picha Halisi ya Marinda (Si lazima)' : 'Real Pleat Proof Photo (Optional)'}
                onUploaded={(url) => setProofPhotoUrl(url)}
              />
              <button
                type="button"
                disabled={completing}
                onClick={markDone}
                className="w-full py-4 px-5 rounded-xl text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Camera className="w-5 h-5" />
                {completing
                  ? sw
                    ? 'Inapakia Picha...'
                    : 'Uploading Photo...'
                  : sw
                    ? 'Pakia Picha ya Marinda & Kamilisha Kazi'
                    : 'Upload Pleat Photo & Mark Done'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
