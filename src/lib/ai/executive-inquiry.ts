import { GoogleGenAI } from '@google/genai';
import { buildExecutiveDailySummary, type ExecutiveDailySummary } from '../daily-summary.ts';
import { db, type AtelierRepository } from '../db/repository.ts';
import { recordAiTelemetry } from '../telemetry.ts';

export interface ExecutiveInquiryHighlight {
  label: string;
  value: string;
  note?: string;
}

export interface ExecutiveInquiryResult {
  question: string;
  answer: string;
  engine: 'gemini_grounded' | 'verified_live_ledger';
  engineNote?: string;
  highlights: ExecutiveInquiryHighlight[];
  followUps: string[];
  groundedAt: string;
}

export type ExecutiveLlmOverride = (prompt: string, systemInstruction: string) => Promise<string>;

function kes(n: number): string {
  return `KES ${Math.round(n).toLocaleString('en-KE')}`;
}

function buildCompactFactPacket(summary: ExecutiveDailySummary) {
  return {
    dateEat: `${summary.eat.displayDate} ${summary.eat.displayTime}`,
    revenue: summary.revenue,
    pipeline: {
      activeQuotes: summary.pipeline.activeQuotesCount,
      lostQuotes: summary.pipeline.lostQuotesCount,
      pipelineMidpointKes: summary.pipeline.pipelineMidpointKes,
      avgQuoteMidpointKes: summary.pipeline.avgQuoteMidpointKes,
      byStatus: summary.pipeline.byStatus,
      topEstates: summary.pipeline.topEstates,
    },
    staffSla: summary.staffSla,
    marketing: summary.marketing,
    ordersLogistics: {
      totalActiveOrders: summary.ordersLogistics.totalActiveOrders,
      pendingDispatchCount: summary.ordersLogistics.pendingDispatchCount,
      stageCounts: summary.ordersLogistics.stageCounts,
      orders: summary.ordersLogistics.orders.map((o) => ({
        orderCode: o.orderCode,
        customerName: o.customerName,
        estateOrTown: o.estateOrTown,
        status: o.status,
        orderType: o.orderType,
        totalAgreedKes: o.totalAgreedKes,
        depositPaidKes: o.depositPaidKes,
        balanceKes: o.balanceKes,
        sourceChannel: o.sourceChannel,
        waybillCode: o.waybillCode,
        busCompany: o.busCompany,
      })),
    },
    inventory: summary.inventory,
    fundiFloor: summary.fundiFloor,
    recommendations: summary.recommendations,
  };
}

export function answerExecutiveInquiryDeterministic(
  question: string,
  summary: ExecutiveDailySummary
): Omit<ExecutiveInquiryResult, 'engine' | 'engineNote'> {
  const q = question.toLowerCase();

  // 1. Order-specific query (#ORD-XXXX)
  const ordMatch = question.match(/#?(ORD-\d{4})/i);
  if (ordMatch) {
    const code = `#${ordMatch[1].toUpperCase()}`;
    const order = summary.ordersLogistics.orders.find((o) => o.orderCode.toUpperCase() === code);
    if (order) {
      return {
        question,
        answer: `${order.orderCode} for ${order.customerName} (${order.estateOrTown}) is currently in "${order.status.replace('_', ' ')}" stage. Agreed total is ${kes(order.totalAgreedKes)} with ${kes(order.depositPaidKes)} recorded paid and ${kes(order.balanceKes)} remaining balance.${
          order.waybillCode ? ` Waybill ${order.waybillCode} dispatched via ${order.busCompany ?? 'carrier'} (${order.plateNumber ?? 'N/A'}).` : ' No cargo waybill has been dispatched yet.'
        }`,
        highlights: [
          { label: 'Order Stage', value: order.status.replace('_', ' ').toUpperCase(), note: order.orderType },
          { label: 'Paid / Total', value: `${kes(order.depositPaidKes)} / ${kes(order.totalAgreedKes)}` },
          { label: 'Remaining Balance', value: kes(order.balanceKes) },
          { label: 'Source Channel', value: order.sourceChannel },
        ],
        followUps: ['List all unpaid balances', 'Which rolls need urgent reorder?', 'Draft tomorrow morning priorities'],
        groundedAt: summary.generatedAt,
      };
    }
  }

  // 2. Staff / salesman / SLA performance
  if (/\b(salesm[ae]n|team|staff|sla|overdue|underperform|doing bad|hassan|grace|compare|breach)\b/i.test(q)) {
    const worst = summary.staffSla.salesmen[0];
    const lines = summary.staffSla.salesmen.map(
      (s) =>
        `${s.fullName} (${s.desk}): ${s.claimedCount}/${s.totalAssigned} claimed (${s.claimRatePct}%), ${s.visitBookedCount + s.convertedCount} booked/won, ${s.overdueCount} overdue >${summary.staffSla.slaThresholdMinutes}m${
          s.overdueLeadCodes.length ? ` (${s.overdueLeadCodes.join(', ')})` : ''
        }.`
    );
    const verdict =
      worst && worst.overdueCount > 0
        ? `${worst.fullName} currently needs attention with ${worst.overdueCount} unanswered quote(s) (${worst.overdueLeadCodes.join(', ')}) past the ${summary.staffSla.slaThresholdMinutes}-minute SLA.`
        : 'All salesmen are currently within the active response SLA window.';

    return {
      question,
      answer: `${verdict}\n\n${lines.join('\n')}`,
      highlights: summary.staffSla.salesmen.map((s) => ({
        label: s.fullName,
        value: `${s.claimRatePct}% claimed`,
        note: s.overdueCount > 0 ? `${s.overdueCount} overdue (${s.overdueLeadCodes.join(', ')})` : `${s.visitBookedCount + s.convertedCount} booked/won`,
      })),
      followUps: ['Which channel brings the most actual M-Pesa?', 'List all unpaid balances', 'Draft tomorrow morning priorities'],
      groundedAt: summary.generatedAt,
    };
  }

  // 3. Marketing channels / attribution / ROI / TikTok / Google / Instagram
  if (/\b(marketing|channel|tiktok|google|instagram|whatsapp|roi|attribution|ad|bring.*most|source)\b/i.test(q)) {
    const byMpesa = [...summary.marketing.channels].sort(
      (a, b) => b.actualMpesaCollectedKes - a.actualMpesaCollectedKes
    );
    const byBook = [...summary.marketing.channels].sort((a, b) => b.agreedOrderValueKes - a.agreedOrderValueKes);
    const topMpesa = byMpesa[0];
    const topBook = byBook[0];
    const breakdown = byMpesa
      .map(
        (c) =>
          `${c.label}: ${kes(c.actualMpesaCollectedKes)} completed M-Pesa · ${kes(c.agreedOrderValueKes)} order book · ${c.leadsCount} quotes (${c.conversionPct}% visit/conv.)`
      )
      .join('\n');

    return {
      question,
      answer: `By strict completed M-Pesa receipts, ${topMpesa?.label ?? 'Direct'} leads with ${kes(topMpesa?.actualMpesaCollectedKes ?? 0)}. By total agreed order value (including B2B/balances), ${topBook?.label ?? 'Direct'} leads with ${kes(topBook?.agreedOrderValueKes ?? 0)}.\n\n${breakdown}\n\nNote: ${summary.marketing.attributionNote}`,
      highlights: byMpesa.slice(0, 4).map((c) => ({
        label: c.label,
        value: kes(c.actualMpesaCollectedKes),
        note: `${kes(c.agreedOrderValueKes)} book · ${c.leadsCount} quotes`,
      })),
      followUps: ['Show M-Pesa revenue breakdown', 'Which estate has the highest pipeline?', 'Who is underperforming today?'],
      groundedAt: summary.generatedAt,
    };
  }

  // 4. Inventory / low stock / rolls / drafts
  if (/\b(stock|roll|inventory|low|reorder|meter|metre|draft|unpublished|fabric|blackout|velvet|linen)\b/i.test(q)) {
    const low = summary.inventory.lowStockRolls;
    const lowText = low.length
      ? low.map((r) => `${r.rollCode} (${r.fabricSku} ${r.fabricName}, lot ${r.dyeLot}): ${r.unreservedMeters.toFixed(1)}m unreserved`).join('\n')
      : 'No rolls are currently below the threshold.';
    const draftText = summary.inventory.draftFabricsCount
      ? `Draft fabrics awaiting publish/pricing: ${summary.inventory.draftSkus.join(', ')}.`
      : 'No unpublished draft fabrics pending.';

    return {
      question,
      answer: `${low.length} roll(s) are currently below your ${summary.inventory.lowStockThresholdMeters}m threshold across ${summary.inventory.totalRollsCount} total rolls (${summary.inventory.totalUnreservedMeters.toLocaleString()}m unreserved overall).\n\n${lowText}\n\n${draftText}`,
      highlights: [
        { label: 'Low-Stock Rolls', value: String(low.length), note: `< ${summary.inventory.lowStockThresholdMeters}m unreserved` },
        { label: 'Total Unreserved', value: `${summary.inventory.totalUnreservedMeters.toLocaleString()} m` },
        { label: 'Published Fabrics', value: String(summary.inventory.publishedFabricsCount) },
        { label: 'Drafts Pending', value: String(summary.inventory.draftFabricsCount), note: summary.inventory.draftSkus.join(', ') || 'None' },
      ],
      followUps: ['Draft tomorrow morning priorities', 'What is the tailoring floor progress?', 'List all unpaid balances'],
      groundedAt: summary.generatedAt,
    };
  }

  // 5. Unpaid balances / revenue / M-Pesa / cashflow
  if (/\b(balance|unpaid|owe|collect|m-?pesa|revenue|cash|income|money|payment|credit|b2b)\b/i.test(q)) {
    const openBalances = summary.ordersLogistics.orders
      .filter((o) => o.status !== 'cancelled' && o.balanceKes > 0)
      .sort((a, b) => b.balanceKes - a.balanceKes);
    const lines = openBalances
      .map((o) => `${o.orderCode} (${o.customerName}, ${o.orderType}): ${kes(o.balanceKes)} remaining of ${kes(o.totalAgreedKes)}`)
      .join('\n');

    return {
      question,
      answer: `Completed M-Pesa collected stands at ${kes(summary.revenue.completedMpesaKes)} across ${summary.revenue.completedTxCount} verified receipts. Active order book totals ${kes(summary.revenue.activeOrdersValueKes)} with ${kes(summary.revenue.outstandingBalancesKes)} still open to collect across ${openBalances.length} order(s). B2B credit utilized: ${kes(summary.revenue.b2bCreditUsedKes)} of ${kes(summary.revenue.b2bCreditLimitKes)}.\n\n${lines || 'All active orders are fully paid.'}`,
      highlights: [
        { label: 'Completed M-Pesa', value: kes(summary.revenue.completedMpesaKes), note: `${summary.revenue.completedTxCount} receipts` },
        { label: 'Outstanding Balances', value: kes(summary.revenue.outstandingBalancesKes), note: `${openBalances.length} open orders` },
        { label: 'Active Order Book', value: kes(summary.revenue.activeOrdersValueKes) },
        { label: 'B2B Credit Used', value: `${kes(summary.revenue.b2bCreditUsedKes)}`, note: `of ${kes(summary.revenue.b2bCreditLimitKes)}` },
      ],
      followUps: ['Which channel brings the most actual M-Pesa?', 'Who is underperforming today?', 'Which rolls need urgent reorder?'],
      groundedAt: summary.generatedAt,
    };
  }

  // 6. Estates / pipeline / tailoring floor / fundi
  if (/\b(estate|location|area|kilimani|westlands|runda|karen|pipeline|quote|lead)\b/i.test(q)) {
    const estLines = summary.pipeline.topEstates
      .map((e) => `${e.estate}: ${e.quotesCount} quote(s), est. ${kes(e.midpointKes)} midpoint`)
      .join('\n');
    return {
      question,
      answer: `Active quote pipeline is ${kes(summary.pipeline.pipelineMidpointKes)} across ${summary.pipeline.activeQuotesCount} open quotes (avg ${kes(summary.pipeline.avgQuoteMidpointKes)}). ${summary.pipeline.highTicketCount} are tagged high-ticket and ${summary.pipeline.b2bIntentCount} B2B.\n\nTop estates:\n${estLines}`,
      highlights: summary.pipeline.topEstates.slice(0, 4).map((e) => ({
        label: e.estate,
        value: kes(e.midpointKes),
        note: `${e.quotesCount} quote(s)`,
      })),
      followUps: ['Who is underperforming today?', 'Which channel brings the most actual M-Pesa?', 'List all unpaid balances'],
      groundedAt: summary.generatedAt,
    };
  }

  if (/\b(fundi|tailor|ticket|floor|workshop|cutting|qc)\b/i.test(q)) {
    return {
      question,
      answer: `Tailoring floor has completed ${summary.fundiFloor.completedTickets} of ${summary.fundiFloor.totalTickets} active job tickets (${summary.fundiFloor.completionPct}%).${
        summary.fundiFloor.pendingTicketCodes.length
          ? ` Remaining tickets in progress: ${summary.fundiFloor.pendingTicketCodes.join(', ')}.`
          : ' Every active ticket is signed off.'
      }`,
      highlights: [
        { label: 'Tickets Completed', value: `${summary.fundiFloor.completedTickets}/${summary.fundiFloor.totalTickets}` },
        { label: 'Completion Rate', value: `${summary.fundiFloor.completionPct}%` },
        { label: 'Pending Dispatch', value: String(summary.ordersLogistics.pendingDispatchCount) },
        { label: 'Active Orders', value: String(summary.ordersLogistics.totalActiveOrders) },
      ],
      followUps: ['List all unpaid balances', 'Which rolls need urgent reorder?', 'Draft tomorrow morning priorities'],
      groundedAt: summary.generatedAt,
    };
  }

  // 7. Morning plan / action checklist / general overview
  const priorityLines = summary.recommendations.map((r, i) => `${i + 1}. [${r.category}] ${r.title} — ${r.detail}`).join('\n');
  return {
    question,
    answer: `Executive snapshot for ${summary.eat.displayDate} (${summary.eat.displayTime}): Completed M-Pesa is ${kes(summary.revenue.completedMpesaKes)}, active quote pipeline is ${kes(summary.pipeline.pipelineMidpointKes)} (${summary.pipeline.activeQuotesCount} quotes), open order balances total ${kes(summary.revenue.outstandingBalancesKes)}, and ${summary.staffSla.activeBreachedCount} quote(s) are currently overdue past ${summary.staffSla.slaThresholdMinutes}m.\n\nTop priorities:\n${priorityLines || 'No urgent issues flagged right now.'}`,
    highlights: [
      { label: 'Completed M-Pesa', value: kes(summary.revenue.completedMpesaKes) },
      { label: 'Open Balances', value: kes(summary.revenue.outstandingBalancesKes) },
      { label: 'Overdue SLA Quotes', value: String(summary.staffSla.activeBreachedCount), note: `>${summary.staffSla.slaThresholdMinutes}m` },
      { label: 'Low-Stock Rolls', value: String(summary.inventory.lowStockRolls.length), note: `<${summary.inventory.lowStockThresholdMeters}m` },
    ],
    followUps: ['Who is underperforming today?', 'Which channel brings the most actual M-Pesa?', 'Which rolls need urgent reorder?'],
    groundedAt: summary.generatedAt,
  };
}

export async function runExecutiveInquiry(
  question: string,
  options?: {
    repo?: AtelierRepository;
    llmOverride?: ExecutiveLlmOverride;
    timeoutMs?: number;
  }
): Promise<ExecutiveInquiryResult> {
  const repo = options?.repo ?? db;
  const trimmed = question.trim();
  const summary = buildExecutiveDailySummary(repo);
  const deterministic = answerExecutiveInquiryDeterministic(trimmed, summary);
  const factPacket = buildCompactFactPacket(summary);

  const systemInstruction = [
    'You are the Executive Analyst for Al-Noor Atelier & Textiles (Nairobi drapery & wholesale business).',
    'Answer the owner’s question concisely, accurately, and directly in plain business prose (3-6 sentences or crisp short bullets).',
    'CRITICAL RULE: Only cite exact numbers, order codes, lead codes, SKUs, roll codes, and staff names present in the provided JSON live ledger. Never invent, round falsely, or extrapolate data.',
    'If asked for recommendations, tie every action directly to a specific overdue quote, low-stock roll, unpaid balance, or draft SKU in the ledger.',
    'Do not use markdown headers or code blocks.',
  ].join('\n');

  const prompt = `LIVE LEDGER SNAPSHOT (JSON):\n${JSON.stringify(factPacket)}\n\nOWNER QUESTION:\n${trimmed}`;

  // Allow injected override for testing
  if (options?.llmOverride) {
    try {
      const llmText = (await options.llmOverride(prompt, systemInstruction))?.trim();
      if (llmText) {
        return {
          ...deterministic,
          answer: llmText,
          engine: 'gemini_grounded',
        };
      }
    } catch {
      return {
        ...deterministic,
        engine: 'verified_live_ledger',
        engineNote: 'Live ledger verified response returned directly.',
      };
    }
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return {
      ...deterministic,
      engine: 'verified_live_ledger',
      engineNote: 'Answered directly from live ledger calculations (Gemini synthesis optional).',
    };
  }

  const timeoutMs = options?.timeoutMs ?? 8000;
  const startedAt = Date.now();
  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const interaction = await ai.interactions.create(
        {
          model: 'gemini-helium',
          input: prompt,
          system_instruction: systemInstruction,
          generation_config: { thinking_level: 'low' },
          store: false,
        },
        { signal: controller.signal }
      );
      const output = interaction.output_text?.trim();
      if (output) {
        recordAiTelemetry({
          feature: 'executive_inquiry',
          model: 'gemini-helium',
          latencyMs: Date.now() - startedAt,
          fallbackUsed: false,
          ok: true,
        });
        return {
          ...deterministic,
          answer: output,
          engine: 'gemini_grounded',
        };
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    recordAiTelemetry({
      feature: 'executive_inquiry',
      model: 'gemini-helium',
      latencyMs: Date.now() - startedAt,
      fallbackUsed: true,
      ok: false,
      errorSummary: (err as Error)?.message,
    });
    return {
      ...deterministic,
      engine: 'verified_live_ledger',
      engineNote: 'Gemini unavailable or timed out; showing verified live ledger answer.',
    };
  }

  return {
    ...deterministic,
    engine: 'verified_live_ledger',
  };
}
