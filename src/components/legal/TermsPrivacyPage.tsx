import React from 'react';
import { ArrowLeft } from 'lucide-react';

export function TermsPrivacyPage({ onBack }: { onBack: () => void }) {
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12 lg:py-16">
      <button
        type="button"
        onClick={onBack}
        className="text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1.5 mb-6 cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Back to storefront
      </button>

      <h1 className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
        Terms, Deposits &amp; Privacy Policy
      </h1>
      <p className="mt-2 text-sm text-[var(--ink-muted)]">Al-Noor Atelier &amp; Textiles · Nairobi, Kenya</p>

      <div className="mt-8 space-y-6 text-sm text-[var(--ink-secondary)] leading-relaxed">
        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 sm:p-6">
          <h2 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">
            1. Home Measure Fee (KES 1,000) &amp; Refunds
          </h2>
          <p className="mt-2">
            The KES 1,000 Nairobi home measurement and swatch visit fee is{' '}
            <strong className="text-[var(--ink-primary)]">100% credited</strong> toward your final curtain order once
            you confirm production. If you cancel more than 24 hours before the scheduled visit, you may reschedule free
            of charge or request a full M-Pesa refund.
          </p>
        </section>

        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 sm:p-6">
          <h2 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">
            2. Custom Tailoring, Deposits &amp; 48-Hour Installation
          </h2>
          <p className="mt-2">
            Once exact laser measurements and dye-lot fabric are approved, a 50% M-Pesa deposit locks your fabric roll
            and initiates tailoring. Standard Nairobi orders are sewn and installed within 48 hours of deposit
            confirmation (double-height villas and motorized rails are scheduled during the site visit). Because custom
            curtains are cut to your exact window dimensions, deposits are non-refundable after cutting begins.
          </p>
        </section>

        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 sm:p-6">
          <h2 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">
            3. Official M-Pesa Receipting
          </h2>
          <p className="mt-2">
            All digital payments should be made strictly to our official M-Pesa Paybill (522533) or via the in-app STK
            prompt. Always retain your M-Pesa SMS receipt alongside your live order tracking link.
          </p>
        </section>

        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 sm:p-6">
          <h2 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">
            4. Privacy &amp; Customer Data
          </h2>
          <p className="mt-2">
            We collect your name, phone/WhatsApp number, estate/area, and window measurements solely to prepare quotes,
            schedule installation visits, send order updates, and issue payment receipts. We do not sell or share your
            contact details with third-party marketers. Request deletion or updates anytime via WhatsApp at +254 722 884
            100.
          </p>
        </section>

        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 sm:p-6">
          <h2 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">
            5. Wholesale (B2B) Credit Terms
          </h2>
          <p className="mt-2">
            Approved trade dealers receive 14-day credit terms up to their assigned limit. Upcountry bus/cargo waybills
            are attached to each dispatch tracker; inspect bales immediately upon collection and report any discrepancies
            within 24 hours.
          </p>
        </section>
      </div>
    </div>
  );
}
