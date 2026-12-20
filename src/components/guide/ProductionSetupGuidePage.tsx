import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckSquare,
  Copy,
  Download,
  Printer,
  RotateCcw,
  Search,
  Square,
} from 'lucide-react';
import {
  ALL_ENV_VARS,
  ENV_VAR_GROUPS,
  SETUP_CHAPTERS,
  WEBHOOK_ENDPOINTS,
  buildEnvTemplateText,
  type EnvVarGroup,
} from '../../lib/setup-guide-data.ts';
import { downloadProductionSetupPdf } from '../../lib/setup-guide-pdf.ts';

interface ProductionSetupGuidePageProps {
  onExitHome: () => void;
}

export function ProductionSetupGuidePage({ onExitHome }: ProductionSetupGuidePageProps) {
  const [completedSteps, setCompletedSteps] = useState<Record<string, boolean>>({});
  const [selectedGroup, setSelectedGroup] = useState<'All' | EnvVarGroup>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);

  const totalSteps = useMemo(
    () => SETUP_CHAPTERS.reduce((sum, ch) => sum + ch.steps.length, 0),
    []
  );
  const doneCount = useMemo(
    () => Object.values(completedSteps).filter(Boolean).length,
    [completedSteps]
  );

  const filteredVars = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return ALL_ENV_VARS.filter((v) => {
      if (selectedGroup !== 'All' && v.group !== selectedGroup) return false;
      if (!q) return true;
      return (
        v.key.toLowerCase().includes(q) ||
        v.group.toLowerCase().includes(q) ||
        v.purpose.toLowerCase().includes(q) ||
        v.whereToGet.toLowerCase().includes(q)
      );
    });
  }, [selectedGroup, searchQuery]);

  const toggleStep = (stepNumber: string) => {
    setCompletedSteps((prev) => ({ ...prev, [stepNumber]: !prev[stepNumber] }));
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      // ignore clipboard errors in restricted frames
    }
  };

  const handleDownloadPdf = () => {
    downloadProductionSetupPdf();
    setPdfNotice('Saved Al-Noor-Atelier-Production-Setup-Guide.pdf');
    setTimeout(() => setPdfNotice(null), 4000);
  };

  const progressPct = totalSteps > 0 ? Math.round((doneCount / totalSteps) * 100) : 0;

  return (
    <div className="min-h-screen bg-[var(--bg-alabaster)] text-[var(--ink-primary)]">
      {/* Dark Espresso Cover Header */}
      <section className="bg-[var(--bg-espresso-dark)] text-[var(--ink-on-dark)] border-b border-[var(--border-dark-subtle)]">
        <div className="h-1 w-full bg-[var(--accent-brass)]" />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-12">
          <div className="flex flex-wrap items-center justify-between gap-4 mb-6 no-print">
            <button
              type="button"
              onClick={onExitHome}
              className="text-xs font-medium text-[var(--ink-on-dark-muted)] hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to storefront
            </button>
            <div className="text-xs text-[var(--ink-on-dark-muted)] flex items-center gap-2">
              <span>Unlisted checklist</span>
              <span aria-hidden="true">·</span>
              <span>No live secrets inside</span>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-end">
            <div className="lg:col-span-8">
              <p className="text-xs font-medium tracking-wider text-[var(--accent-brass)]">
                Al-Noor Atelier · Follow Steps 01 → 09 in Order
              </p>
              <h1 className="mt-2 font-serif-editorial text-4xl sm:text-5xl font-semibold leading-tight text-[var(--ink-on-dark)]">
                Step-by-Step Production Setup Checklist
              </h1>
              <p className="mt-3 text-sm sm:text-base text-[var(--ink-on-dark-muted)] max-w-2xl leading-relaxed">
                Exact clicks, exact key names to paste into Settings → Secrets, and one-line checks to verify every step worked.
              </p>
            </div>

            <div className="lg:col-span-4 flex flex-wrap lg:flex-col items-stretch gap-2.5 no-print">
              <button
                type="button"
                onClick={handleDownloadPdf}
                className="px-5 py-3 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] transition-colors inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                Download PDF Checklist
              </button>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => copyText('env-template', buildEnvTemplateText())}
                  className="px-4 py-2.5 rounded-lg text-xs font-semibold bg-[var(--bg-espresso-card)] border border-[var(--border-dark-subtle)] text-[var(--ink-on-dark)] hover:border-[var(--accent-brass)] transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  {copiedId === 'env-template' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      Copied .env
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy .env
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-4 py-2.5 rounded-lg text-xs font-semibold bg-[var(--bg-espresso-card)] border border-[var(--border-dark-subtle)] text-[var(--ink-on-dark)] hover:border-[var(--accent-brass)] transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print
                </button>
              </div>
              {pdfNotice && (
                <p className="text-xs text-emerald-300 text-center lg:text-left">{pdfNotice}</p>
              )}
            </div>
          </div>

          <div className="mt-8 pt-5 border-t border-[var(--border-dark-subtle)] grid grid-cols-2 md:grid-cols-4 gap-6 text-xs">
            <div>
              <span className="text-[var(--ink-on-dark-muted)] block">Total Keys</span>
              <span className="mt-1 font-mono-code text-base font-semibold text-[var(--ink-on-dark)] tabular-nums block">
                {ALL_ENV_VARS.length} Env Keys
              </span>
            </div>
            <div>
              <span className="text-[var(--ink-on-dark-muted)] block">Cloud SQL</span>
              <span className="mt-1 font-mono-code text-sm font-semibold text-[var(--ink-on-dark)] block">
                ai-studio-2bc50ab8
              </span>
            </div>
            <div>
              <span className="text-[var(--ink-on-dark-muted)] block">Firebase Project</span>
              <span className="mt-1 font-mono-code text-sm font-semibold text-[var(--ink-on-dark)] block">
                steam-courier-6k4jk
              </span>
            </div>
            <div>
              <span className="text-[var(--ink-on-dark-muted)] block">Completed</span>
              <span className="mt-1 font-mono-code text-base font-semibold text-[var(--accent-brass)] tabular-nums block">
                {doneCount} / {totalSteps} steps ({progressPct}%)
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Main Layout */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-12 grid grid-cols-1 lg:grid-cols-12 gap-10">
        {/* Sticky Roadmap */}
        <aside className="lg:col-span-3 no-print">
          <div className="lg:sticky lg:top-20 space-y-6">
            <div className="pb-5 border-b border-[var(--border-hairline)]">
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="font-semibold text-[var(--ink-primary)]">Progress</span>
                <span className="font-mono-code text-[var(--ink-secondary)] tabular-nums">
                  {doneCount}/{totalSteps}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--bg-stone-elevated)] overflow-hidden">
                <div
                  className="h-full bg-[var(--cta-emerald)] transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              {doneCount > 0 && (
                <button
                  type="button"
                  onClick={() => setCompletedSteps({})}
                  className="mt-2.5 text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset checkmarks
                </button>
              )}
            </div>

            <nav aria-label="Setup chapters" className="space-y-1">
              <p className="text-xs font-semibold text-[var(--ink-muted)] mb-2">Order of Steps</p>
              {SETUP_CHAPTERS.map((ch) => {
                const chDone = ch.steps.filter((s) => completedSteps[s.stepNumber]).length;
                return (
                  <a
                    key={ch.id}
                    href={`#chapter-${ch.id}`}
                    className="flex items-start justify-between gap-2 py-1.5 px-2.5 -mx-2.5 rounded-lg text-xs hover:bg-[var(--bg-linen)] transition-colors"
                  >
                    <span className="flex items-start gap-2 min-w-0">
                      <span className="font-mono-code text-[var(--accent-brass-hover)] shrink-0">
                        {ch.number}
                      </span>
                      <span className="text-[var(--ink-secondary)] leading-snug">{ch.title}</span>
                    </span>
                    <span className="font-mono-code text-[11px] text-[var(--ink-muted)] shrink-0 tabular-nums">
                      {chDone}/{ch.steps.length}
                    </span>
                  </a>
                );
              })}

              <div className="pt-3 mt-3 border-t border-[var(--border-hairline)] space-y-1">
                <a
                  href="#appendix-env"
                  className="block py-1.5 px-2.5 -mx-2.5 rounded-lg text-xs text-[var(--ink-secondary)] hover:bg-[var(--bg-linen)]"
                >
                  All {ALL_ENV_VARS.length} Env Keys
                </a>
                <a
                  href="#appendix-webhooks"
                  className="block py-1.5 px-2.5 -mx-2.5 rounded-lg text-xs text-[var(--ink-secondary)] hover:bg-[var(--bg-linen)]"
                >
                  Webhook URLs
                </a>
                <a
                  href="#appendix-template"
                  className="block py-1.5 px-2.5 -mx-2.5 rounded-lg text-xs text-[var(--ink-secondary)] hover:bg-[var(--bg-linen)]"
                >
                  Full .env Template
                </a>
              </div>
            </nav>
          </div>
        </aside>

        {/* Step-by-Step Content */}
        <div className="lg:col-span-9 space-y-12 min-w-0">
          {SETUP_CHAPTERS.map((ch) => {
            const groupVars = ch.relatedGroup
              ? ALL_ENV_VARS.filter((v) => v.group === ch.relatedGroup)
              : [];

            return (
              <section
                key={ch.id}
                id={`chapter-${ch.id}`}
                className="scroll-mt-24 pb-10 border-b border-[var(--border-hairline)]"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-muted)]">
                  <span className="font-mono-code font-semibold text-[var(--accent-brass-hover)]">
                    Chapter {ch.number}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>~{ch.estimatedTime}</span>
                  <span aria-hidden="true">·</span>
                  <span>{ch.goal}</span>
                </div>

                <h2 className="mt-1 font-serif-editorial text-3xl font-semibold text-[var(--ink-primary)]">
                  {ch.title}
                </h2>

                {/* Actionable Step Cards */}
                <div className="mt-5 space-y-4">
                  {ch.steps.map((step) => {
                    const checked = Boolean(completedSteps[step.stepNumber]);
                    return (
                      <div
                        key={step.stepNumber}
                        className={`rounded-xl border transition-colors p-4 sm:p-5 ${
                          checked
                            ? 'bg-[var(--cta-emerald-soft)] border-[var(--cta-emerald)]/35'
                            : 'bg-[var(--bg-linen)] border-[var(--border-hairline)]'
                        }`}
                      >
                        <div className="flex items-start gap-3.5">
                          <button
                            type="button"
                            onClick={() => toggleStep(step.stepNumber)}
                            aria-label={`Mark step ${step.stepNumber} ${checked ? 'incomplete' : 'complete'}`}
                            className="mt-0.5 shrink-0 text-[var(--cta-emerald)] hover:opacity-80 cursor-pointer no-print"
                          >
                            {checked ? (
                              <CheckSquare className="w-5 h-5" />
                            ) : (
                              <Square className="w-5 h-5 text-[var(--ink-muted)]" />
                            )}
                          </button>

                          <div className="min-w-0 flex-1 space-y-2.5">
                            <div className="flex flex-wrap items-baseline gap-2.5">
                              <span className="font-mono-code text-xs font-semibold text-[var(--accent-brass-hover)] tabular-nums">
                                {step.stepNumber}
                              </span>
                              <h3
                                className={`text-base font-semibold ${
                                  checked
                                    ? 'text-[var(--cta-emerald)] line-through decoration-[var(--cta-emerald)]/50'
                                    : 'text-[var(--ink-primary)]'
                                }`}
                              >
                                {step.title}
                              </h3>
                            </div>

                            {/* Crisp numbered click-by-click instructions */}
                            <ol className="space-y-1.5 pl-0.5">
                              {step.actions.map((act, idx) => (
                                <li
                                  key={idx}
                                  className="flex items-start gap-2.5 text-sm text-[var(--ink-primary)] leading-snug"
                                >
                                  <span className="font-mono-code text-xs font-semibold text-[var(--ink-muted)] mt-0.5 shrink-0 w-4">
                                    {idx + 1}.
                                  </span>
                                  <span>{act}</span>
                                </li>
                              ))}
                            </ol>

                            {/* Exact keys to paste */}
                            {step.keysToSet && step.keysToSet.length > 0 && (
                              <div className="pt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                                <span className="text-[var(--ink-muted)] font-medium">
                                  Paste into Secrets:
                                </span>
                                {step.keysToSet.map((k) => (
                                  <button
                                    key={`${step.stepNumber}-${k}`}
                                    type="button"
                                    onClick={() => copyText(`${step.stepNumber}-${k}`, k)}
                                    className="font-mono-code font-semibold text-[var(--ink-primary)] bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] hover:border-[var(--cta-emerald)] px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer"
                                    title={`Copy ${k}`}
                                  >
                                    {k}
                                    {copiedId === `${step.stepNumber}-${k}` ? (
                                      <Check className="w-3 h-3 text-[var(--cta-emerald)]" />
                                    ) : (
                                      <Copy className="w-3 h-3 opacity-45 no-print" />
                                    )}
                                  </button>
                                ))}
                              </div>
                            )}

                            {/* Single-line success check */}
                            <p className="text-xs font-semibold text-[var(--cta-emerald)] pt-0.5">
                              Check: {step.check}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Copyable Terminal Commands */}
                {ch.commands && ch.commands.length > 0 && (
                  <div className="mt-4 space-y-3">
                    {ch.commands.map((cmd, idx) => {
                      const cid = `${ch.id}-cmd-${idx}`;
                      return (
                        <div
                          key={cid}
                          className="rounded-xl bg-[var(--bg-espresso-dark)] text-[var(--ink-on-dark)] p-4"
                        >
                          <div className="flex items-center justify-between gap-3 mb-2">
                            <span className="text-xs font-medium text-[var(--accent-brass)]">
                              {cmd.label}
                            </span>
                            <button
                              type="button"
                              onClick={() => copyText(cid, cmd.code)}
                              className="text-xs text-[var(--ink-on-dark-muted)] hover:text-white inline-flex items-center gap-1 cursor-pointer no-print shrink-0"
                            >
                              {copiedId === cid ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  Copy
                                </>
                              )}
                            </button>
                          </div>
                          <pre className="font-mono-code text-xs leading-relaxed overflow-x-auto text-[#F7F4EF]">
                            {cmd.code}
                          </pre>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Quick Table of Keys for This Chapter */}
                {groupVars.length > 0 && (
                  <div className="mt-5 overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[var(--bg-linen)] border-b border-[var(--border-hairline)] text-[var(--ink-secondary)]">
                        <tr>
                          <th className="px-4 py-2.5 font-semibold">Variable Key</th>
                          <th className="px-4 py-2.5 font-semibold">Level</th>
                          <th className="px-4 py-2.5 font-semibold">Example</th>
                          <th className="px-4 py-2.5 font-semibold">Where to Get It</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-hairline)]">
                        {groupVars.map((v) => (
                          <tr key={v.key}>
                            <td className="px-4 py-2 font-mono-code font-semibold text-[var(--ink-primary)] whitespace-nowrap">
                              {v.key}
                            </td>
                            <td className="px-4 py-2 text-[var(--ink-secondary)] whitespace-nowrap">
                              {v.requirement}
                            </td>
                            <td className="px-4 py-2 font-mono-code text-[11px] text-[var(--ink-secondary)]">
                              {v.example}
                            </td>
                            <td className="px-4 py-2 text-[var(--ink-secondary)]">
                              {v.whereToGet}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            );
          })}

          {/* Appendix A: Master Variable Reference */}
          <section id="appendix-env" className="scroll-mt-24 space-y-5">
            <div>
              <p className="font-mono-code text-xs font-semibold text-[var(--accent-brass-hover)]">
                Appendix A
              </p>
              <h2 className="mt-1 font-serif-editorial text-3xl font-semibold text-[var(--ink-primary)]">
                All {ALL_ENV_VARS.length} Environment Variable Keys
              </h2>
            </div>

            <div className="space-y-3 no-print">
              <div className="relative max-w-md">
                <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search keys (DARAJA, SQL, WHATSAPP)..."
                  className="w-full pl-9 pr-4 py-2 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap gap-1.5">
                {(['All', ...ENV_VAR_GROUPS] as const).map((grp) => (
                  <button
                    key={grp}
                    type="button"
                    onClick={() => setSelectedGroup(grp)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      selectedGroup === grp
                        ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)]'
                        : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] hover:bg-[var(--bg-stone-elevated)]'
                    }`}
                  >
                    {grp}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-linen)] border-b border-[var(--border-hairline)] text-[var(--ink-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Group</th>
                    <th className="px-4 py-3 font-semibold">Variable Key</th>
                    <th className="px-4 py-3 font-semibold">Level</th>
                    <th className="px-4 py-3 font-semibold">Where to Get It</th>
                    <th className="px-4 py-3 font-semibold">Purpose</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {filteredVars.map((v) => (
                    <tr key={v.key} className="hover:bg-[var(--bg-linen)]/50">
                      <td className="px-4 py-2.5 text-[var(--ink-muted)] whitespace-nowrap">{v.group}</td>
                      <td className="px-4 py-2.5 font-mono-code font-semibold text-[var(--ink-primary)] whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => copyText(`master-${v.key}`, v.key)}
                          className="hover:text-[var(--cta-emerald)] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {v.key}
                          {copiedId === `master-${v.key}` ? (
                            <Check className="w-3 h-3 text-[var(--cta-emerald)]" />
                          ) : (
                            <Copy className="w-3 h-3 opacity-40 no-print" />
                          )}
                        </button>
                      </td>
                      <td className="px-4 py-2.5 text-[var(--ink-secondary)] whitespace-nowrap">
                        {v.requirement}
                      </td>
                      <td className="px-4 py-2.5 text-[var(--ink-secondary)]">{v.whereToGet}</td>
                      <td className="px-4 py-2.5 text-[var(--ink-secondary)]">{v.purpose}</td>
                    </tr>
                  ))}
                  {filteredVars.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-[var(--ink-muted)]">
                        No keys match &ldquo;{searchQuery}&rdquo;.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Appendix B: Webhook URLs */}
          <section id="appendix-webhooks" className="scroll-mt-24 space-y-4">
            <div>
              <p className="font-mono-code text-xs font-semibold text-[var(--accent-brass-hover)]">
                Appendix B
              </p>
              <h2 className="mt-1 font-serif-editorial text-3xl font-semibold text-[var(--ink-primary)]">
                Webhook &amp; Operational URLs
              </h2>
            </div>

            <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-linen)] border-b border-[var(--border-hairline)] text-[var(--ink-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Method</th>
                    <th className="px-4 py-3 font-semibold">Path</th>
                    <th className="px-4 py-3 font-semibold">Auth / Token</th>
                    <th className="px-4 py-3 font-semibold">Purpose</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {WEBHOOK_ENDPOINTS.map((w) => (
                    <tr key={`${w.method}-${w.path}`}>
                      <td className="px-4 py-2.5 font-mono-code font-semibold text-[var(--cta-emerald)] whitespace-nowrap">
                        {w.method}
                      </td>
                      <td className="px-4 py-2.5 font-mono-code text-[var(--ink-primary)] whitespace-nowrap">
                        {w.path}
                      </td>
                      <td className="px-4 py-2.5 text-[var(--ink-secondary)]">{w.auth}</td>
                      <td className="px-4 py-2.5 text-[var(--ink-secondary)]">{w.purpose}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Appendix C: Copy-Paste .env Template */}
          <section id="appendix-template" className="scroll-mt-24 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="font-mono-code text-xs font-semibold text-[var(--accent-brass-hover)]">
                  Appendix C
                </p>
                <h2 className="mt-1 font-serif-editorial text-3xl font-semibold text-[var(--ink-primary)]">
                  Copy-Paste .env Template
                </h2>
              </div>
              <button
                type="button"
                onClick={() => copyText('appendix-env-copy', buildEnvTemplateText())}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] inline-flex items-center gap-1.5 cursor-pointer no-print"
              >
                {copiedId === 'appendix-env-copy' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    Copied template
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy full .env
                  </>
                )}
              </button>
            </div>

            <div className="rounded-xl bg-[var(--bg-espresso-dark)] text-[#F7F4EF] p-5 overflow-x-auto">
              <pre className="font-mono-code text-xs leading-relaxed">{buildEnvTemplateText()}</pre>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
