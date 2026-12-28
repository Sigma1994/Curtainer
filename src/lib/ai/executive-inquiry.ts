import { GoogleGenAI } from '@google/genai';
import {
  buildExecutiveDailySummary,
  formatTeamScorecardForWhatsApp,
  resolveLeadHandlerUserId,
  type ExecutiveDailySummary,
} from '../daily-summary.ts';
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

function buildCompactFactPacket(summary: ExecutiveDailySummary, repo: AtelierRepository) {
  const shop = repo.getShop();
  const usersById = new Map(repo.listUsers().map((u) => [u.id, u]));
  const ordersById = new Map(repo.listOrders().map((o) => [o.id, o]));

  const fabrics = repo.listFabrics(true).map((f) => ({
    sku: f.sku,
    name: f.name,
    category: f.category,
    origin: f.origin,
    rollWidthCm: f.rollWidthCm,
    retailPriceKes: f.retailPriceKes,
    wholesaleTiers: f.wholesaleTiers,
    isPublished: f.isPublished,
    lowStockManual: Boolean(f.lowStockManual),
    totalUnreservedMeters: Number(f.totalUnreservedMeters.toFixed(1)),
    rolls: f.rolls.map((r) => ({
      rollCode: r.rollCode,
      dyeLot: r.dyeLot,
      availableMeters: r.availableMeters,
      reservedMeters: r.reservedMeters,
      unreservedMeters: Number(Math.max(0, r.availableMeters - r.reservedMeters).toFixed(1)),
      status: r.status,
    })),
  }));

  const allLeads = repo.listLeads();
  const allUsers = repo.listUsers();
  const slaByUser = new Map(summary.staffSla.salesmen.map((s) => [s.userId, s]));
  const staffDirectory = allUsers.map((u) => {
    const userLeads = allLeads.filter(
      (l) => resolveLeadHandlerUserId(l, allUsers) === u.id && l.status !== 'converted' && l.status !== 'lost'
    );
    const sla = slaByUser.get(u.id);
    return {
      fullName: u.fullName,
      role: u.role,
      isActive: u.isActive,
      desk: sla?.desk ?? null,
      openLeadsCount: userLeads.length,
      newLeadsCount: userLeads.filter((l) => l.status === 'new' || l.status === 'needs_followup').length,
      overdueLeadsCount: sla?.overdueCount ?? 0,
      overdueLeadCodes: sla?.overdueLeadCodes ?? [],
      wonCount: sla?.convertedCount ?? 0,
      wonRevenueKes: sla?.wonRevenueKes ?? 0,
      visitBookedCount: sla?.visitBookedCount ?? 0,
      openFollowUpCount: sla?.openFollowUpCount ?? 0,
      lostCount: sla?.lostCount ?? 0,
    };
  });

  const leads = allLeads.map((l) => {
    const handlerId = resolveLeadHandlerUserId(l, allUsers);
    const assignee = handlerId ? usersById.get(handlerId) : undefined;
    return {
      leadCode: l.leadCode,
      customerName: l.customerName ?? 'Client',
      customerPhone: l.customerPhone,
      estate: l.estate ?? null,
      status: l.status,
      sourceChannel: l.sourceChannel,
      estMinKes: l.estMinKes,
      estMaxKes: l.estMaxKes,
      assignedSalesman: assignee?.fullName ?? (l.assignedTo ?? l.ownerId ?? 'Unassigned'),
      assignedRole: assignee?.role ?? null,
      intentScore: l.intentScore,
      intentReason: l.intentReason ?? null,
      measuredSummary: l.measuredSummary ?? null,
      slaEscalatedAt: l.slaEscalatedAt ?? null,
      createdAt: l.createdAt,
    };
  });

  const fundiTickets = repo.listOrderItems().map((oi) => {
    const ord = ordersById.get(oi.orderId);
    const fab = repo.getFabricById(oi.fabricId);
    return {
      ticketCode: oi.ticketCode,
      orderCode: ord?.orderCode ?? oi.orderId,
      customerName: ord?.customerName ?? null,
      fabricSku: fab?.sku ?? oi.fabricId,
      windowLabel: oi.windowLabel,
      widthCm: oi.widthCm,
      heightCm: oi.heightCm,
      metersAllocated: oi.metersAllocated,
      fundiDone: oi.fundiDone,
    };
  });

  const mpesaTransactions = repo
    .getRawState()
    .mpesaTransactions.slice(0, 25)
    .map((tx) => ({
      mpesaReceipt: tx.mpesaReceipt,
      amountKes: tx.amountKes,
      purpose: tx.purpose,
      status: tx.status,
      phone: tx.phone,
      orderCode: tx.orderId ? (ordersById.get(tx.orderId)?.orderCode ?? tx.orderId) : null,
      createdAt: tx.createdAt,
    }));

  return {
    dateEat: `${summary.eat.displayDate} ${summary.eat.displayTime}`,
    pricingRules: shop.pricingRules,
    revenue: summary.revenue,
    pipeline: {
      activeQuotes: summary.pipeline.activeQuotesCount,
      lostQuotes: summary.pipeline.lostQuotesCount,
      pipelineMidpointKes: summary.pipeline.pipelineMidpointKes,
      avgQuoteMidpointKes: summary.pipeline.avgQuoteMidpointKes,
      byStatus: summary.pipeline.byStatus,
      topEstates: summary.pipeline.topEstates,
    },
    leads,
    staffDirectory,
    staffSla: summary.staffSla,
    marketing: summary.marketing,
    ordersLogistics: {
      totalActiveOrders: summary.ordersLogistics.totalActiveOrders,
      pendingDispatchCount: summary.ordersLogistics.pendingDispatchCount,
      stageCounts: summary.ordersLogistics.stageCounts,
      orders: summary.ordersLogistics.orders.map((o) => {
        const full = repo.listOrders().find((ord) => ord.orderCode === o.orderCode);
        return {
          orderCode: o.orderCode,
          customerName: o.customerName,
          customerPhone: full?.customerPhone ?? null,
          estateOrTown: o.estateOrTown,
          status: o.status,
          orderType: o.orderType,
          paymentMethod: full?.paymentMethod ?? null,
          totalAgreedKes: o.totalAgreedKes,
          depositPaidKes: o.depositPaidKes,
          balanceKes: o.balanceKes,
          sourceChannel: o.sourceChannel,
          measuredSummary: full?.measuredSummary ?? null,
          waybillCode: o.waybillCode,
          busCompany: o.busCompany,
          createdAt: full?.createdAt ?? null,
        };
      }),
    },
    fabrics,
    inventory: summary.inventory,
    fundiFloor: summary.fundiFloor,
    fundiTickets,
    mpesaTransactions,
    recommendations: summary.recommendations,
  };
}

export function answerExecutiveInquiryDeterministic(
  question: string,
  summary: ExecutiveDailySummary,
  repo?: AtelierRepository
): Omit<ExecutiveInquiryResult, 'engine' | 'engineNote'> {
  const q = question.toLowerCase();

  const extractTargetRecipient = (raw: string): string | null => {
    const m = raw.match(/\b(?:to|for|kwa)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/);
    if (!m) return null;
    const candidate = m[1].trim();
    if (/^(Kiswahili|Swahili|Sheng|WhatsApp|Sms|Order|Quote|Today|Tomorrow|Payment|Balance|M-?Pesa|Al-?Noor)$/i.test(candidate)) {
      return null;
    }
    return candidate;
  };

  const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const matchesPersonName = (fullName: string, target: string): boolean => {
    const tokens = target
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    if (tokens.length === 0) return false;
    return tokens.every((t) => new RegExp(`\\b${escapeRegex(t)}\\b`, 'i').test(fullName));
  };

  const findOrdersByPerson = (target: string) =>
    summary.ordersLogistics.orders.filter(
      (o) => o.status !== 'cancelled' && matchesPersonName(o.customerName, target)
    );

  const findLeadsByPerson = (target: string) => {
    if (!repo) return [];
    return repo
      .listLeads()
      .filter((l) => l.customerName && matchesPersonName(l.customerName, target));
  };

  // 0. Kiswahili / Swahili message drafting & customer payment reminders
  const wantsSwahili = /\b(kiswahili|swahili|sheng|kwa\s+kiswahili)\b/i.test(q);
  const wantsReminderDraft = /\b(reminder|remind)\b/i.test(q) || (/\b(draft|write|compose)\b/i.test(q) && /\b(message|sms|whatsapp|reminder|follow[- ]?up|note)\b/i.test(q));
  if (wantsSwahili || wantsReminderDraft) {
    const ordMatch = question.match(/#?(ORD-\d{4})/i);
    const ordCode = ordMatch ? `#${ordMatch[1].toUpperCase()}` : null;
    const recipient = extractTargetRecipient(question);
    const matchedOrder =
      (ordCode ? summary.ordersLogistics.orders.find((o) => o.orderCode.toUpperCase() === ordCode) : undefined) ??
      (recipient ? findOrdersByPerson(recipient)[0] : undefined);
    const matchedLead = !matchedOrder && recipient ? findLeadsByPerson(recipient)[0] : undefined;
    const paybill = repo?.getShop().mpesaShortcode ?? null;

    if (matchedOrder) {
      const firstName = matchedOrder.customerName.split(/\s+/)[0] || matchedOrder.customerName;
      const stageLabel = matchedOrder.status.replace('_', ' ');
      const paybillText = paybill ? `kupitia M-Pesa Paybill *${paybill}*` : 'kupitia M-Pesa Paybill / Till yetu';
      const balanceLine =
        matchedOrder.balanceKes > 0
          ? `Tumepokea malipo ya awali ya *${kes(matchedOrder.depositPaidKes)}* kati ya jumla ya *${kes(matchedOrder.totalAgreedKes)}*. Salio lililobaki ni *${kes(matchedOrder.balanceKes)}* — tafadhali lipa ${paybillText}.`
          : `Tunashukuru, oda yako imelipwa kikamilifu (*${kes(matchedOrder.totalAgreedKes)}*).`;
      const msg = wantsSwahili
        ? `*Kumbukumbu ya Oda ${matchedOrder.orderCode} (${matchedOrder.customerName})*\nHujambo ${firstName}! Hii ni kumbukumbu ya heshima kuhusu oda yako ya mapazia *${matchedOrder.orderCode}* (${matchedOrder.estateOrTown}, hatua: ${stageLabel}).\n${balanceLine}\nAsante sana kwa kuchagua Al-Noor Atelier!`
        : `*Reminder Draft — ${matchedOrder.orderCode} (${matchedOrder.customerName})*\nHi ${firstName}, a polite reminder regarding your curtain order *${matchedOrder.orderCode}* (${matchedOrder.estateOrTown}, currently ${stageLabel}).\n${
            matchedOrder.balanceKes > 0
              ? `Deposit paid: *${kes(matchedOrder.depositPaidKes)}* of *${kes(matchedOrder.totalAgreedKes)}*. Remaining balance: *${kes(matchedOrder.balanceKes)}*.`
              : `Your order of *${kes(matchedOrder.totalAgreedKes)}* is fully paid.`
          }\nThank you for choosing Al-Noor Atelier!`;
      return {
        question,
        answer: msg,
        highlights: [
          { label: 'Client', value: matchedOrder.customerName, note: matchedOrder.orderCode },
          { label: 'Balance', value: kes(matchedOrder.balanceKes) },
          { label: 'Language', value: wantsSwahili ? 'Kiswahili' : 'English' },
        ],
        followUps: ['List all unpaid balances', `Status of ${matchedOrder.orderCode}?`],
        groundedAt: summary.generatedAt,
      };
    }

    if (matchedLead) {
      const displayName = matchedLead.customerName || recipient || 'Mteja';
      const firstName = displayName.split(/\s+/)[0];
      const msg = wantsSwahili
        ? `*Kumbukumbu ya Nukuu ${matchedLead.leadCode} (${displayName})*\nHujambo ${firstName}! Hii ni kumbukumbu ya heshima kutoka Al-Noor Atelier kuhusu nukuu yako *${matchedLead.leadCode}* (${matchedLead.estate || 'Nairobi'}, makadirio *${kes(matchedLead.estMinKes)}–${kes(matchedLead.estMaxKes)}*). Tuko tayari kukusaidia kuendelea. Asante sana!`
        : `*Follow-Up Draft — ${matchedLead.leadCode} (${displayName})*\nHi ${firstName}, just checking in politely on your Al-Noor Atelier quote *${matchedLead.leadCode}* (${matchedLead.estate || 'Nairobi'}, est. *${kes(matchedLead.estMinKes)}–${kes(matchedLead.estMaxKes)}*). Let us know when you would like to proceed!`;
      return {
        question,
        answer: msg,
        highlights: [
          { label: 'Lead', value: displayName, note: matchedLead.leadCode },
          { label: 'Estimate', value: `${kes(matchedLead.estMinKes)}–${kes(matchedLead.estMaxKes)}` },
          { label: 'Language', value: wantsSwahili ? 'Kiswahili' : 'English' },
        ],
        followUps: ['List all unpaid balances', 'Show open quotes by estate'],
        groundedAt: summary.generatedAt,
      };
    }

    const who = recipient || 'Mteja';
    const note = recipient
      ? `_Note: No active order or quote found for "${recipient}" in the live ledger._\n\n`
      : '';
    const msg = wantsSwahili
      ? `${note}*Ujumbe wa Kumbukumbu (${who})*\nHujambo ${who}! Hii ni kumbukumbu ya heshima kutoka Al-Noor Atelier kuhusu oda yako ya mapazia. Tafadhali wasiliana nasi au thibitisha malipo yako unapokuwa tayari. Asante sana kwa ushirikiano wako!`
      : `${note}*Polite Reminder (${who})*\nHi ${who}, this is a polite reminder from Al-Noor Atelier regarding your curtain order. Please reach out whenever you are ready to proceed. Thank you for choosing us!`;
    return {
      question,
      answer: msg,
      highlights: [
        { label: 'Recipient', value: who, note: recipient ? 'Not in active ledger' : 'General draft' },
        { label: 'Language', value: wantsSwahili ? 'Kiswahili' : 'English' },
      ],
      followUps: ['List all unpaid balances', 'Show M-Pesa revenue breakdown'],
      groundedAt: summary.generatedAt,
    };
  }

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

  // 1a. Quote / Lead-specific query (#QT-XXXX) or SKU-specific query when repo available
  if (repo) {
    const qtMatch = question.match(/#?(QT-\d{4})/i);
    if (qtMatch) {
      const lead = repo.getLeadByCode(qtMatch[1]);
      if (lead) {
        const assignee = lead.assignedTo ? repo.getUserById(lead.assignedTo)?.fullName : 'Unassigned';
        return {
          question,
          answer: `${lead.leadCode} — ${lead.customerName ?? 'Client'} (${lead.estate || 'Nairobi'}, ${lead.customerPhone}): status "${lead.status}", est. ${kes(lead.estMinKes)}–${kes(lead.estMaxKes)}, source ${lead.sourceChannel}, assigned to ${assignee}.`,
          highlights: [
            { label: 'Quote', value: lead.leadCode, note: lead.status },
            { label: 'Estimate', value: `${kes(lead.estMinKes)}–${kes(lead.estMaxKes)}` },
            { label: 'Assigned', value: assignee ?? 'Unassigned' },
          ],
          followUps: ['Who is underperforming today?', 'List all unpaid balances'],
          groundedAt: summary.generatedAt,
        };
      }
    }
    const skuMatch = question.match(/\b([A-Z]{2,4}-\d{2,4})\b/i);
    if (skuMatch) {
      const fab = repo.getFabricBySku(skuMatch[1]);
      if (fab) {
        const rolls = repo.listRolls(fab.id);
        const free = rolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
        const baseWholesale = fab.wholesaleTiers.tier1_1_4;
        const margin = fab.retailPriceKes - baseWholesale;
        return {
          question,
          answer: `*${fab.sku} — ${fab.name}*\n• Retail: *${kes(fab.retailPriceKes)}/m* · Wholesale T1: *${kes(baseWholesale)}/m* _(margin ${kes(margin)}/m)_\n• Free Stock: *${free.toFixed(1)}m* across ${rolls.length} roll(s) · _${fab.isPublished ? 'Published' : 'Draft'}_`,
          highlights: [
            { label: 'Retail / Wholesale T1', value: `${kes(fab.retailPriceKes)} / ${kes(baseWholesale)}` },
            { label: 'Free Stock', value: `${free.toFixed(1)} m`, note: `${rolls.length} rolls` },
            { label: 'Margin / m', value: kes(margin) },
          ],
          followUps: ['Which rolls need urgent reorder?', 'Compare retail vs wholesale'],
          groundedAt: summary.generatedAt,
        };
      }
    }
  }

  // 1a-bis. Customer-specific debt/balance/payment lookup (e.g. "How much does Amina Hassan owe?")
  if (/\b(owe[sd]?|owing|balance|unpaid|paid\s+so\s+far|still\s+due|how\s+much\s+does|how\s+much\s+did|how\s+much\s+has)\b/i.test(q)) {
    const matchedOrders = summary.ordersLogistics.orders.filter((o) => {
      if (o.status === 'cancelled') return false;
      const parts = o.customerName
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((p) => p.length >= 3);
      if (parts.length === 0) return false;
      const fullMatch = q.includes(o.customerName.toLowerCase());
      const firstOrLastMatch = parts.some((p) => new RegExp(`\\b${escapeRegex(p)}\\b`, 'i').test(q));
      return (
        fullMatch ||
        (firstOrLastMatch &&
          !/\b(hassan|kimani|salesm[ae]n|staff|team|who\s+owes)\b/i.test(
            q.replace(new RegExp(escapeRegex(parts[0]), 'i'), '')
          ))
      );
    });

    const exactOrFullMatches = summary.ordersLogistics.orders.filter(
      (o) => o.status !== 'cancelled' && q.includes(o.customerName.toLowerCase())
    );
    const chosenOrders = exactOrFullMatches.length > 0 ? exactOrFullMatches : matchedOrders;

    if (chosenOrders.length > 0) {
      const totalOwed = chosenOrders.reduce((s, o) => s + o.balanceKes, 0);
      const totalAgreed = chosenOrders.reduce((s, o) => s + o.totalAgreedKes, 0);
      const totalPaid = chosenOrders.reduce((s, o) => s + o.depositPaidKes, 0);
      const lines = chosenOrders.map(
        (o) =>
          `• *${o.orderCode}* (${o.estateOrTown} · ${o.status.replace('_', ' ')}): *${kes(o.balanceKes)} owed* _(Paid ${kes(o.depositPaidKes)} of ${kes(o.totalAgreedKes)})_`
      );
      return {
        question,
        answer: `*Balance for ${chosenOrders[0].customerName}*\n• *Total Owed:* *${kes(totalOwed)}* _(Paid ${kes(totalPaid)} of ${kes(totalAgreed)})_\n${lines.join('\n')}`,
        highlights: [
          { label: 'Customer', value: chosenOrders[0].customerName },
          { label: 'Total Owed', value: kes(totalOwed) },
          { label: 'Deposit Paid', value: kes(totalPaid), note: `of ${kes(totalAgreed)}` },
        ],
        followUps: [`Write a polite reminder to ${chosenOrders[0].customerName.split(' ')[0]} in Kiswahili`, 'List all unpaid balances'],
        groundedAt: summary.generatedAt,
      };
    }

    // If a specific person name was asked about (not generic "who owes") and no order matched, say so cleanly
    const specificNameMatch = question.match(/\b(?:does|did|has)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s+(?:owe|paid|have)\b/);
    if (specificNameMatch) {
      const target = specificNameMatch[1].trim();
      const matchedLead = findLeadsByPerson(target)[0];
      if (matchedLead) {
        return {
          question,
          answer: `*No Active Order Balance for ${matchedLead.customerName}*\n• Found open quote *${matchedLead.leadCode}* (${matchedLead.status}, est. *${kes(matchedLead.estMinKes)}–${kes(matchedLead.estMaxKes)}*) — no invoice balance yet.`,
          highlights: [
            { label: 'Quote', value: matchedLead.leadCode, note: matchedLead.status },
            { label: 'Estimate', value: `${kes(matchedLead.estMinKes)}–${kes(matchedLead.estMaxKes)}` },
          ],
          followUps: ['List all unpaid balances'],
          groundedAt: summary.generatedAt,
        };
      }
      return {
        question,
        answer: `*No Balance Found for ${target}*\n• "${target}" does not match any active order or quote in the live ledger.\n• Total owed across active orders: *${kes(summary.revenue.outstandingBalancesKes)}* (${summary.revenue.ordersWithBalanceCount} order(s)).`,
        highlights: [
          { label: 'Lookup', value: target, note: 'Not found' },
          { label: 'All Open Balances', value: kes(summary.revenue.outstandingBalancesKes) },
        ],
        followUps: ['List all unpaid balances', 'Show open quotes by estate'],
        groundedAt: summary.generatedAt,
      };
    }
  }

  // 1b. Retail vs Wholesale comparison (evaluate before generic "compare" staff keyword)
  if (/\b(retail\s+vs\.?\s+wholesale|wholesale\s+vs\.?\s+retail|compare\s+(?:retail|wholesale))\b/i.test(q)) {
    const active = summary.ordersLogistics.orders.filter((o) => o.status !== 'cancelled');
    const retailOrders = active.filter((o) => o.orderType !== 'wholesale');
    const wholesaleOrders = active.filter((o) => o.orderType === 'wholesale');
    const sumVal = (list: typeof active) => list.reduce((s, o) => s + o.totalAgreedKes, 0);
    const sumPaid = (list: typeof active) => list.reduce((s, o) => s + o.depositPaidKes, 0);
    const sumBal = (list: typeof active) => list.reduce((s, o) => s + o.balanceKes, 0);

    return {
      question,
      answer: `*Retail vs Wholesale (Active Order Book)*\n• *Retail:* ${retailOrders.length} order(s) · *${kes(sumVal(retailOrders))}* total · ${kes(sumPaid(retailOrders))} paid · ${kes(sumBal(retailOrders))} owed\n• *Wholesale / B2B:* ${wholesaleOrders.length} order(s) · *${kes(sumVal(wholesaleOrders))}* total · ${kes(sumPaid(wholesaleOrders))} paid · ${kes(sumBal(wholesaleOrders))} owed\n• *B2B Credit Used:* ${kes(summary.revenue.b2bCreditUsedKes)} of ${kes(summary.revenue.b2bCreditLimitKes)}`,
      highlights: [
        { label: 'Retail Orders', value: kes(sumVal(retailOrders)), note: `${retailOrders.length} active` },
        { label: 'Wholesale Orders', value: kes(sumVal(wholesaleOrders)), note: `${wholesaleOrders.length} active` },
        { label: 'B2B Credit Used', value: kes(summary.revenue.b2bCreditUsedKes), note: `of ${kes(summary.revenue.b2bCreditLimitKes)}` },
      ],
      followUps: ['List all unpaid balances', 'Which channel brings the most actual M-Pesa?', 'Draft tomorrow morning priorities'],
      groundedAt: summary.generatedAt,
    };
  }

  // 2a. Staff assignment / who should handle pending unconverted inquiries
  if (
    repo &&
    /\b(most\s+appr?opriate|best\s+suited|who\s+(?:should|to)\s+(?:send|assign|handle)|assign.*(?:inquir|lead|quote)|(?:pending|unconverted|open)\s+(?:unconverted\s+)?(?:inquir(?:y|ies)|leads?|quotes?))\b/i.test(
      q
    )
  ) {
    const openLeads = repo
      .listLeads()
      .filter((l) => l.status !== 'converted' && l.status !== 'lost');
    const needsAttention = openLeads.filter((l) => l.status === 'new' || l.status === 'contacted');
    const booked = openLeads.filter((l) => l.status === 'visit_booked');
    const reps = repo.listUsers().filter((u) => u.isActive && (u.role === 'salesman' || u.role === 'owner'));
    const usersById = new Map(reps.map((u) => [u.id, u]));

    const pickRecommendedStaff = (estate: string, intentScore: string, currentAssigneeId?: string) => {
      const current = currentAssigneeId ? usersById.get(currentAssigneeId) : undefined;
      if (current) return current;
      const lowerEst = estate.toLowerCase();
      if (/\b(westlands|karen|south\s*c|lavington)\b/.test(lowerEst)) {
        return reps.find((u) => u.id === 'u-sales-2') ?? reps[0];
      }
      if (intentScore === 'high_ticket' && /\b(runda|muthaiga)\b/.test(lowerEst)) {
        return reps.find((u) => u.role === 'owner') ?? reps[0];
      }
      return reps.find((u) => u.id === 'u-sales-1') ?? reps[0];
    };

    const actionLines = (needsAttention.length > 0 ? needsAttention : openLeads).map((l) => {
      const rec = pickRecommendedStaff(l.estate || '', l.intentScore, l.ownerId || l.assignedTo);
      const roleNote = rec?.role === 'owner' ? 'Owner — high-ticket/villa desk' : rec?.companyOrTown || 'Sales Rep';
      const urgentTag = l.status === 'new' ? 'NEW · reply ASAP' : 'Contacted · book visit/close';
      return `• *${rec?.fullName ?? 'Hassan Ali'}* _(${roleNote})_ → *${l.leadCode}* (${l.customerName ?? 'Client'}, ${l.estate || 'Nairobi'}, est. ${kes(Math.round((l.estMinKes + l.estMaxKes) / 2))}) — _${urgentTag}_`;
    });

    const bookedLine =
      booked.length > 0
        ? `\n\n*Already Visit-Booked (${booked.length})*\n` +
          booked
            .map((l) => {
              const rep = usersById.get(l.ownerId || l.assignedTo || '') ?? reps[0];
              return `• ${l.leadCode} (${l.customerName ?? 'Client'}, ${l.estate}) — ${rep?.fullName ?? 'Assigned Rep'}`;
            })
            .join('\n')
        : '';

    return {
      question,
      answer: `*Staff Assignment for Pending Inquiries*\n${
        needsAttention.length > 0
          ? `*${needsAttention.length} unconverted quote(s)* need immediate follow-up (${openLeads.length} total open):\n\n${actionLines.join('\n')}${bookedLine}`
          : openLeads.length > 0
            ? `All *${openLeads.length}* open inquiries are visit-booked:\n\n${actionLines.join('\n')}`
            : '• No pending unconverted inquiries right now.'
      }`,
      highlights: [
        { label: 'Needs Action Now', value: String(needsAttention.length), note: `${openLeads.length} total open` },
        { label: 'Visit Booked', value: String(booked.length) },
        { label: 'Active Reps', value: String(reps.length), note: '2-Role Desk' },
      ],
      followUps: ['Who is underperforming today?', 'Show open quotes by estate', 'List all unpaid balances'],
      groundedAt: summary.generatedAt,
    };
  }

  // 2. Staff / salesman / SLA performance
  if (
    /\b(salesm[ae]n|team|staff|sla|overdue|underperform\w*|doing bad|slacking|lagging|hassan|grace|abdi|compare|breach)\b/i.test(
      q
    )
  ) {
    const scorecard = formatTeamScorecardForWhatsApp(summary.staffSla);

    return {
      question,
      answer: scorecard.text,
      highlights: summary.staffSla.salesmen.map((s) => ({
        label: s.role === 'owner' ? `${s.fullName} (Owner)` : s.fullName,
        value: s.overdueCount > 0 ? `${s.overdueCount} overdue` : `${s.convertedCount} won`,
        note:
          s.overdueCount > 0
            ? `${s.overdueLeadCodes.join(', ')} · ${s.convertedCount} won`
            : [
                s.visitBookedCount > 0 ? `${s.visitBookedCount} visit` : '',
                s.openFollowUpCount > 0 ? `${s.openFollowUpCount} calling` : '',
                s.lostCount > 0 ? `${s.lostCount} lost` : '',
              ]
                .filter(Boolean)
                .join(' · ') || '0 overdue',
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
          `• *${c.label}*: *${kes(c.actualMpesaCollectedKes)}* completed M-Pesa · ${kes(c.agreedOrderValueKes)} book _(${c.leadsCount} quotes · ${c.conversionPct}% conv.)_`
      )
      .join('\n');

    return {
      question,
      answer: `*Marketing Attribution*\n• *Top Cash (M-Pesa):* ${topMpesa?.label ?? 'Direct'} (${kes(topMpesa?.actualMpesaCollectedKes ?? 0)})\n• *Top Order Book:* ${topBook?.label ?? 'Direct'} (${kes(topBook?.agreedOrderValueKes ?? 0)})\n\n${breakdown}`,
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
    const lowSkus = summary.inventory.lowStockFabrics;
    const remnants = summary.inventory.remnantRolls;
    const flagged = summary.inventory.flaggedLowFabrics;
    const lowestHealthy = repo
      ? repo
          .listFabrics(true)
          .slice()
          .sort((a, b) => a.totalUnreservedMeters - b.totalUnreservedMeters)[0]
      : undefined;

    const lowText = lowSkus.length
      ? `*Low Stock Items (<${summary.inventory.lowStockThresholdMeters}m in best dye lot — Reorder Needed)*\n${lowSkus
          .map(
            (f) =>
              `• *${f.fabricSku}* — ${f.fabricName}: *${f.totalUnreservedMeters.toFixed(1)}m total left* _(best lot ${f.bestDyeLot ?? 'N/A'}: ${f.maxDyeLotMeters.toFixed(1)}m across ${f.rollCount} roll${f.rollCount === 1 ? '' : 's'})_`
          )
          .join('\n')}`
      : `• *No urgent low-stock items* — all *${summary.inventory.publishedFabricsCount}* items have ≥${summary.inventory.lowStockThresholdMeters}m available in a single dye lot.${
          lowestHealthy
            ? ` Lowest stock SKU overall is *${lowestHealthy.sku}* (${lowestHealthy.name}) with *${lowestHealthy.totalUnreservedMeters.toFixed(1)}m* free.`
            : ''
        }`;

    const remnantText = remnants.length
      ? `*End-of-Roll Remnants (Cut First — SKU Still In Stock)*\n${remnants
          .map(
            (r) =>
              `• *${r.rollCode}* — ${r.fabricName}: *${r.unreservedMeters.toFixed(1)}m on this bolt* _(${r.otherHealthyMeters.toFixed(1)}m on sibling roll · ${r.skuTotalMeters.toFixed(1)}m SKU total)_`
          )
          .join('\n')}`
      : '';

    const flaggedText = flagged.length
      ? `*Flagged Low (Manual)*\n${flagged
          .map((f) => `• *${f.fabricSku}* — ${f.fabricName}: *${f.unreservedMeters.toFixed(1)}m available* _(marked low manually)_`)
          .join('\n')}`
      : '';

    const draftText = summary.inventory.draftFabricsCount
      ? `*Drafts Pending Publish:* ${summary.inventory.draftSkus.join(', ')}`
      : '• No unpublished draft fabrics pending.';

    const headerTitle =
      lowSkus.length > 0 || flagged.length > 0
        ? `*Low Stock Alert* — ${lowSkus.length} item(s) under ${summary.inventory.lowStockThresholdMeters}m${
            flagged.length ? ` · ${flagged.length} SKU flagged manually` : ''
          } (${summary.inventory.totalUnreservedMeters.toLocaleString()}m total available).`
        : `*Stock Healthy — No Reorders Needed* _(${summary.inventory.totalUnreservedMeters.toLocaleString()}m total across ${summary.inventory.totalRollsCount} rolls)_`;

    return {
      question,
      answer: `${headerTitle}\n\n${lowText}${remnantText ? `\n\n${remnantText}` : ''}${flaggedText ? `\n\n${flaggedText}` : ''}\n\n${draftText}`,
      highlights: [
        {
          label: 'Low Stock Items',
          value: String(lowSkus.length + flagged.length),
          note: `${lowSkus.length} <${summary.inventory.lowStockThresholdMeters}m · ${flagged.length} flagged`,
        },
        {
          label: 'Cut-First Remnants',
          value: String(remnants.length),
          note: 'Healthy SKU stock elsewhere',
        },
        { label: 'Total Unreserved', value: `${summary.inventory.totalUnreservedMeters.toLocaleString()} m` },
        { label: 'Drafts Pending', value: String(summary.inventory.draftFabricsCount), note: summary.inventory.draftSkus.join(', ') || 'None' },
      ],
      followUps: ['Draft tomorrow morning priorities', 'List all unpaid balances'],
      groundedAt: summary.generatedAt,
    };
  }

  // 5. Unpaid balances / revenue / M-Pesa / cashflow
  if (/\b(balances?|unpaid|owes?|owing|collect(?:ed|ing)?|m-?pesa|revenue|cash|income|money|payments?|credits?|b2b)\b/i.test(q)) {
    const openBalances = summary.ordersLogistics.orders
      .filter((o) => o.status !== 'cancelled' && o.balanceKes > 0)
      .sort((a, b) => b.balanceKes - a.balanceKes);
    const lines = openBalances
      .map((o) => `• *${o.orderCode}* — ${o.customerName} _(${o.orderType})_: *${kes(o.balanceKes)} owed* of ${kes(o.totalAgreedKes)}`)
      .join('\n');

    return {
      question,
      answer: `*Cash & Unpaid Balances*\n• *Paid Today (EAT):* *${kes(summary.revenue.paidTodayEatKes)}* _(This month ${kes(summary.revenue.paidThisMonthEatKes)} · All-time ${kes(summary.revenue.completedMpesaKes)})_\n• *Active order book:* *${kes(summary.revenue.activeOrdersValueKes)}* · *Owed:* *${kes(summary.revenue.outstandingBalancesKes)}* across ${openBalances.length} order(s)${summary.revenue.readyToCollectCount > 0 ? ` _(${kes(summary.revenue.readyToCollectKes)} ready now)_` : ''}\n• *B2B Credit Used:* ${kes(summary.revenue.b2bCreditUsedKes)} of ${kes(summary.revenue.b2bCreditLimitKes)}\n\n${lines ? `*Orders with Balance*\n${lines}` : '• All active orders are fully paid.'}`,
      highlights: [
        { label: 'Paid Today (EAT)', value: kes(summary.revenue.paidTodayEatKes), note: `Month: ${kes(summary.revenue.paidThisMonthEatKes)}` },
        { label: 'Owed on Active Orders', value: kes(summary.revenue.outstandingBalancesKes), note: `${openBalances.length} orders` },
        { label: 'Active Order Book', value: kes(summary.revenue.activeOrdersValueKes) },
        { label: 'B2B Credit Used', value: `${kes(summary.revenue.b2bCreditUsedKes)}`, note: `of ${kes(summary.revenue.b2bCreditLimitKes)}` },
      ],
      followUps: ['Which channel brings the most actual M-Pesa?', 'Who is underperforming today?', 'Which rolls need urgent reorder?'],
      groundedAt: summary.generatedAt,
    };
  }

  // 6. Estates / pipeline / tailoring floor / fundi
  const estateNamesFromLedger = summary.pipeline.topEstates
    .map((e) => e.estate.toLowerCase().trim())
    .filter((name) => name.length >= 3 && q.includes(name));
  if (
    estateNamesFromLedger.length > 0 ||
    /\b(estates?|locations?|areas?|kilimani|westlands|runda|karen|kileleshwa|lavington|nyali|mombasa|pipeline|quotes?|leads?)\b/i.test(
      q
    )
  ) {
    const estLines = summary.pipeline.topEstates
      .map((e) => `• *${e.estate}*: ${e.quotesCount} quote(s) · est. *${kes(e.midpointKes)}*`)
      .join('\n');
    return {
      question,
      answer: `*Open Quotes & Estates*\n• *Open Pipeline:* *${kes(summary.pipeline.pipelineMidpointKes)}* across ${summary.pipeline.activeQuotesCount} quotes _(avg ${kes(summary.pipeline.avgQuoteMidpointKes)} · ${summary.pipeline.highTicketCount} high-ticket · ${summary.pipeline.b2bIntentCount} B2B)_\n\n*Top estates*\n${estLines}`,
      highlights: summary.pipeline.topEstates.slice(0, 4).map((e) => ({
        label: e.estate,
        value: kes(e.midpointKes),
        note: `${e.quotesCount} quote(s)`,
      })),
      followUps: ['Who is underperforming today?', 'Which channel brings the most actual M-Pesa?', 'List all unpaid balances'],
      groundedAt: summary.generatedAt,
    };
  }

  if (/\b(fundis?|tailors?|tickets?|floor|workshop|cutting|qc)\b/i.test(q)) {
    return {
      question,
      answer: `*Tailoring floor*\n• *Completed:* *${summary.fundiFloor.completedTickets}/${summary.fundiFloor.totalTickets}* job tickets (${summary.fundiFloor.completionPct}%)\n• ${
        summary.fundiFloor.pendingTicketCodes.length
          ? `*Pending Tickets:* ${summary.fundiFloor.pendingTicketCodes.join(', ')}`
          : 'Every active ticket is signed off.'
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
  const priorityLines = summary.recommendations.map((r, i) => `${i + 1}. *${r.title}* — ${r.detail}`).join('\n');
  return {
    question,
    answer: `*Executive Snapshot* _(${summary.eat.displayDate} · ${summary.eat.displayTime})_\n• *Paid Today:* *${kes(summary.revenue.paidTodayEatKes)}* _(Month ${kes(summary.revenue.paidThisMonthEatKes)})_\n• *Owed on Orders:* *${kes(summary.revenue.outstandingBalancesKes)}* across ${summary.revenue.ordersWithBalanceCount} order(s)\n• *Open Quotes:* ${summary.pipeline.activeQuotesCount} (est. ${kes(summary.pipeline.pipelineMidpointKes)}) · *${summary.staffSla.activeBreachedCount}* overdue >${summary.staffSla.slaThresholdMinutes}m\n\n*Top priorities*\n${priorityLines || '• No urgent issues flagged right now.'}`,
    highlights: [
      { label: 'Paid Today (EAT)', value: kes(summary.revenue.paidTodayEatKes), note: `Month: ${kes(summary.revenue.paidThisMonthEatKes)}` },
      { label: 'Owed on Active Orders', value: kes(summary.revenue.outstandingBalancesKes), note: `${summary.revenue.ordersWithBalanceCount} orders` },
      { label: 'Open Quotes Est.', value: kes(summary.pipeline.pipelineMidpointKes), note: `${summary.pipeline.activeQuotesCount} open` },
      {
        label: 'Low Stock Items',
        value: String(summary.inventory.lowStockFabrics.length + summary.inventory.flaggedLowFabrics.length),
        note: `${summary.inventory.lowStockFabrics.length} <${summary.inventory.lowStockThresholdMeters}m · ${summary.inventory.flaggedLowFabrics.length} flagged`,
      },
    ],
    followUps: ['Who is underperforming today?', 'Which channel brings the most actual M-Pesa?', 'Which items need urgent reorder?'],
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
  const deterministic = answerExecutiveInquiryDeterministic(trimmed, summary, repo);
  const factPacket = buildCompactFactPacket(summary, repo);

  const systemInstruction = [
    'You are the AI Operations Analyst & WhatsApp Assistant for Al-Noor Atelier & Textiles (Nairobi drapery, retail & wholesale business).',
    'Answer ANY admin prompt—direct lookups, what-if math, multi-table comparisons, Swahili/Sheng requests, customer message drafts, or strategy—by reasoning accurately from the provided JSON live ledger.',
    'STRICT ACCURACY RULE: Only cite exact numbers, order codes, lead codes, SKUs, roll codes, customer names, and staff names present in the JSON live ledger. Never invent figures or orders.',
    'INVENTORY & LOW-STOCK RULE: Evaluate low stock at the fabric SKU / single-dye-lot level (`inventory.lowStockFabrics` and `inventory.flaggedLowFabrics`). A fabric is NOT low stock just because one roll has <6m (`inventory.remnantRolls`) when another roll of the same SKU has healthy stock. Clearly distinguish SKU shortages needing reorder vs cut-first end-of-roll remnants.',
    'DRAFTING & REMINDER RULE: When asked to write/draft a reminder or message to a named person (e.g., Brian, Amin, Amina), always address that exact person by name. If they match an order or lead in the JSON live ledger, include their exact order/quote code, amount paid, balance owed, estate, and stage. If they do NOT match any record in the JSON live ledger, briefly note that no matching order was found for them in the ledger, then provide a clean, polite, ready-to-send draft addressed specifically to them without inventing fake amounts or codes.',
    'STAFF ASSIGNMENT & INQUIRY RULE: Always use `staffDirectory` and `staffSla.salesmen` (which include ALL quote handlers including `owner` when assigned quotes). Never say everyone is within SLA if `staffSla.activeBreachedCount > 0` or any row has `overdueCount > 0`. Separate Won orders (with KES) from Visits Booked, Follow-up/Calling, Lost, and Overdue (>15m) in plain English without cryptic slashes or claimed percentages. When asked who should handle inquiries, list EVERY active `new`/`needs_followup` and `contacted` lead (prioritizing `new` and high-ticket or overdue SLA leads — never omit a `new` lead), distinguish leads that are already `visit_booked`, and give actionable workload/SLA-based recommendations.',
    'MANDATORY RESPONSE STANDARDS:',
    '1. CLARITY: Lead with the direct answer or key figure immediately in plain, unambiguous language.',
    '2. PRECISION: Keep replies short, exact, and to the point (target 3–6 crisp lines; zero filler or repetition).',
    '3. STYLED WHATSAPP FORMATTING: Use single-asterisk *Bold Headings* on their own line, keep inline *bold figures* inside their sentence, put each bullet (`• Label: Value`) on its own new line, and separate sections with a blank line. Never use `**double asterisks**`, `#` markdown headings, or code blocks.',
  ].join('\n');

  const prompt = `LIVE LEDGER SNAPSHOT (JSON):\n${JSON.stringify(factPacket)}\n\nADMIN PROMPT:\n${trimmed}`;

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

  const formatForWhatsApp = (rawOutput: string): string =>
    rawOutput
      .replace(/```[\s\S]*?```/g, (block) => block.replace(/^```[a-z]*\n?|\n?```$/gi, '').trim())
      .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
      .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
      .replace(/([^\n])(\s*•\s+)/g, '$1\n• ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

  const callGeminiModel = async (model: string, modelTimeoutMs: number): Promise<string | null> => {
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), modelTimeoutMs);
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const interactionPromise = ai.interactions.create(
        {
          model,
          input: prompt,
          system_instruction: systemInstruction,
          generation_config: { thinking_level: 'minimal' },
          store: false,
        },
        { signal: controller.signal }
      );
      const abortPromise = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        controller.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        });
      });
      const interaction = await Promise.race([interactionPromise, abortPromise]);
      const rawOutput = interaction.output_text?.trim();
      if (rawOutput) {
        recordAiTelemetry({
          feature: 'executive_inquiry',
          model,
          latencyMs: Date.now() - startedAt,
          fallbackUsed: model !== 'gemini-helium',
          ok: true,
        });
        return formatForWhatsApp(rawOutput);
      }
      recordAiTelemetry({
        feature: 'executive_inquiry',
        model,
        latencyMs: Date.now() - startedAt,
        fallbackUsed: true,
        ok: false,
        errorSummary: 'Empty output_text',
      });
      return null;
    } catch (err) {
      recordAiTelemetry({
        feature: 'executive_inquiry',
        model,
        latencyMs: Date.now() - startedAt,
        fallbackUsed: true,
        ok: false,
        errorSummary: (err as Error)?.message,
      });
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const primaryTimeoutMs = options?.timeoutMs ?? 10000;
  const modelsToTry: Array<{ model: string; timeoutMs: number }> = [
    { model: 'gemini-helium', timeoutMs: primaryTimeoutMs },
    { model: 'gemini-3.5-flash-lite', timeoutMs: Math.min(8000, primaryTimeoutMs) },
  ];

  for (const candidate of modelsToTry) {
    const answer = await callGeminiModel(candidate.model, candidate.timeoutMs);
    if (answer) {
      return {
        ...deterministic,
        answer,
        engine: 'gemini_grounded',
        engineNote:
          candidate.model === 'gemini-helium'
            ? undefined
            : 'Answered via Gemini fast failover model grounded in live ledger.',
      };
    }
  }

  return {
    ...deterministic,
    engine: 'verified_live_ledger',
    engineNote: 'Gemini unavailable or timed out; showing verified live ledger answer.',
  };
}
