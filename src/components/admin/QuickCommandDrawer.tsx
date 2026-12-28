import React, { useState } from 'react';
import { Send } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import { AdminModal } from './AdminModal.tsx';

interface QuickCommandDrawerProps {
  open: boolean;
  onClose: () => void;
  defaultPhone?: string;
  onExecuted: () => void;
}

const QUICK_CHIPS = [
  'daily summary',
  'update measures',
  '#ORD-8821 ready for installation',
  'paid #QT-4091 25000',
];

export function QuickCommandDrawer({ open, onClose, defaultPhone, onExecuted }: QuickCommandDrawerProps) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<Array<{ role: 'owner' | 'bot'; text: string }>>([]);
  const [pendingDraftText, setPendingDraftText] = useState<string | undefined>(undefined);

  const runCommand = async (commandText: string) => {
    const trimmed = commandText.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    setHistory((prev) => [...prev, { role: 'owner', text: trimmed }]);
    setText('');
    try {
      const res = await authFetch('/api/whatsapp/admin-command', {
        method: 'POST',
        body: JSON.stringify({
          senderPhone: defaultPhone || '254722884100',
          text: trimmed,
          pendingDraftText,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Command failed.');
      setHistory((prev) => [...prev, { role: 'bot', text: data.replyText || 'Done.' }]);
      setPendingDraftText(data.awaitingFollowUp ? trimmed : undefined);
      onExecuted();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminModal
      open={open}
      onClose={onClose}
      title="Quick Admin Command"
      subtitle="Owner-only WhatsApp command console (measures, stages, prices, payments)."
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {QUICK_CHIPS.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => runCommand(chip)}
              disabled={busy}
              className="min-h-[38px] px-3 rounded-lg text-xs font-medium bg-[var(--bg-linen)] border border-[var(--border-hairline)] hover:border-[var(--accent-brass)] cursor-pointer disabled:opacity-50"
            >
              {chip}
            </button>
          ))}
        </div>

        <div className="max-h-64 overflow-y-auto space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5">
          {history.length === 0 ? (
            <p className="text-xs text-[var(--ink-muted)]">
              Try &ldquo;#ORD-8821: Lounge 305x258cm&rdquo; or tap a quick command above.
            </p>
          ) : (
            history.map((msg, idx) => (
              <div
                key={idx}
                className={`rounded-lg px-3 py-2 text-xs whitespace-pre-wrap leading-relaxed ${
                  msg.role === 'owner'
                    ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)] ml-8'
                    : 'bg-[var(--bg-alabaster)] text-[var(--ink-primary)] border border-[var(--border-hairline)] mr-8'
                }`}
              >
                {msg.text}
              </div>
            ))
          )}
        </div>

        {error && (
          <p role="alert" className="text-xs text-[var(--status-crimson)]">
            {error}
          </p>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            runCommand(text);
          }}
          className="flex gap-2"
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Type WhatsApp admin command..."
            className="flex-1 min-h-[44px] sm:min-h-[40px] px-3.5 rounded-lg text-sm bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy || !text.trim()}
            className="min-h-[44px] sm:min-h-[40px] px-4 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <Send className="w-4 h-4" />
            Send
          </button>
        </form>
      </div>
    </AdminModal>
  );
}
