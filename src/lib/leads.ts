import { scoreLeadIntent } from './ai/intent-scorer.ts';
import { db, SHOP_ID, type AtelierRepository } from './db/repository.ts';
import type { Lead, SourceChannel } from './db/types.ts';
import { normalizeEastAfricaPhone } from './phone.ts';

export interface CreateLeadInput {
  customerPhone: string;
  customerName?: string;
  estate?: string;
  sourceChannel?: SourceChannel;
  estimatorSnapshot: Record<string, unknown>;
  estMinKes: number;
  estMaxKes: number;
  windowCount: number;
  maxHeightCm?: number;
  notes?: string;
}

export async function createLeadWithRouting(input: CreateLeadInput, repo: AtelierRepository = db) {
  const normalizedPhone = normalizeEastAfricaPhone(input.customerPhone);
  const intent = scoreLeadIntent({
    notes: input.notes,
    estate: input.estate,
    estMaxKes: input.estMaxKes,
    windowCount: input.windowCount,
    maxHeightCm: input.maxHeightCm,
  });

  return repo.getLeadMutex().runExclusive(() => {
    const state = repo.getRawState();
    const shop = repo.getShop();
    const salesmen = state.users.filter((u) => u.role === 'salesman' && u.isActive);
    const owner = state.users.find((u) => u.role === 'owner' && u.isActive);

    let assignedUser = salesmen[0] ?? owner;
    if (intent.routeToOwnerVip && owner) {
      assignedUser = owner;
    } else if (salesmen.length > 0) {
      assignedUser = salesmen[state.salesmanRoundRobinIdx % salesmen.length];
      state.salesmanRoundRobinIdx += 1;
    }

    const leadCode = repo.nextLeadCode();
    const lead: Lead = {
      id: `lead-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      shopId: SHOP_ID,
      leadCode,
      sourceChannel: input.sourceChannel ?? 'direct',
      customerPhone: normalizedPhone,
      customerName: input.customerName?.trim() || 'Website Prospect',
      estate: input.estate?.trim() || 'Nairobi',
      estimatorSnapshot: input.estimatorSnapshot,
      estMinKes: Math.round(input.estMinKes),
      estMaxKes: Math.round(input.estMaxKes),
      intentScore: intent.intentScore,
      intentReason: intent.intentReason,
      assignedTo: assignedUser?.id,
      status: 'new',
      createdAt: new Date().toISOString(),
    };

    // Persist in centralized ledger BEFORE generating wa.me link
    state.leads.unshift(lead);

    let ownerNotificationSent = false;
    if (intent.routeToOwnerVip && owner) {
      ownerNotificationSent = true;
      repo.pushOutboxMessage(
        owner.phone,
        `VIP LEAD ${leadCode} (${intent.intentScore.toUpperCase()}): ${lead.customerName} in ${lead.estate} — Est KES ${lead.estMinKes.toLocaleString()}–${lead.estMaxKes.toLocaleString()}. Reason: ${intent.intentReason}`,
        'whatsapp'
      );
    }

    const summaryText = `Habari Al-Noor Atelier! Quote ${leadCode} (${lead.estate}): ${input.windowCount} windows, Est KES ${lead.estMinKes.toLocaleString()}–${lead.estMaxKes.toLocaleString()}. Name: ${lead.customerName}`;
    const whatsappUrl = `https://wa.me/${shop.whatsappOfficialNumber}?text=${encodeURIComponent(summaryText)}`;

    return {
      lead,
      leadCode: lead.leadCode,
      trackingLeadId: lead.id,
      whatsappUrl,
      assignedToName: assignedUser?.fullName ?? 'Abdi Noor',
      ownerNotificationSent,
    };
  });
}

export function isWithinEatBusinessHours(now = new Date()): boolean {
  // EAT is UTC+3
  const eatHour = (now.getUTCHours() + 3) % 24;
  return eatHour >= 8 && eatHour < 20;
}

export function runSlaSweep(
  options?: { now?: Date; forceBusinessHours?: boolean; slaMinutes?: number },
  repo: AtelierRepository = db
) {
  const now = options?.now ?? new Date();
  const slaMinutes = options?.slaMinutes ?? 15;
  const inHours = options?.forceBusinessHours || isWithinEatBusinessHours(now);

  if (!inHours) {
    return { skipped: true, reason: 'Outside 08:00-20:00 EAT business hours', escalatedCount: 0, escalatedLeads: [] };
  }

  const state = repo.getRawState();
  const salesmen = state.users.filter((u) => u.role === 'salesman' && u.isActive);
  const owner = state.users.find((u) => u.role === 'owner');
  const escalatedLeads: Lead[] = [];

  for (const lead of state.leads) {
    if (lead.status !== 'new' || lead.slaEscalatedAt) continue;
    const ageMinutes = (now.getTime() - new Date(lead.createdAt).getTime()) / 60_000;
    if (ageMinutes >= slaMinutes) {
      const prevAssignee = lead.assignedTo;
      const nextAssignee = salesmen.find((s) => s.id !== prevAssignee) ?? owner ?? salesmen[0];
      lead.assignedTo = nextAssignee?.id;
      lead.slaEscalatedAt = now.toISOString();

      state.slaEscalationLogs.unshift({
        id: `sla-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        leadCode: lead.leadCode,
        fromUserId: prevAssignee,
        toUserId: nextAssignee?.id,
        reason: `Unclaimed for ${Math.round(ageMinutes)}m (> ${slaMinutes}m SLA)`,
        createdAt: now.toISOString(),
      });

      if (owner) {
        repo.pushOutboxMessage(
          owner.phone,
          `SLA ALERT: Lead ${lead.leadCode} (${lead.estate}) unclaimed for ${Math.round(ageMinutes)}m. Reassigned to ${nextAssignee?.fullName ?? 'Owner'}.`,
          'whatsapp'
        );
      }
      escalatedLeads.push(lead);
    }
  }

  return {
    skipped: false,
    escalatedCount: escalatedLeads.length,
    escalatedLeads,
  };
}

export interface ChannelAttributionRow {
  channel: SourceChannel;
  label: string;
  leadsCount: number;
  visitsBooked: number;
  paidOrders: number;
  verifiedRevenueKes: number;
}

export function computeMarketingAttribution(repo: AtelierRepository = db): ChannelAttributionRow[] {
  const state = repo.getRawState();
  const channels: Array<{ channel: SourceChannel; label: string }> = [
    { channel: 'tiktok', label: 'TikTok' },
    { channel: 'google', label: 'Google Search' },
    { channel: 'instagram', label: 'Instagram' },
    { channel: 'whatsapp', label: 'WhatsApp Direct' },
    { channel: 'direct', label: 'Walk-In / Direct' },
  ];

  return channels.map(({ channel, label }) => {
    const channelLeads = state.leads.filter((l) => l.sourceChannel === channel && l.status !== 'lost');
    const visitsBooked = channelLeads.filter((l) => l.status === 'visit_booked' || l.status === 'converted').length;

    const channelOrders = state.orders.filter((o) => {
      if (o.status === 'cancelled') return false;
      const linkedLead = o.leadId ? state.leads.find((l) => l.id === o.leadId) : undefined;
      const resolvedChannel = o.sourceChannel ?? linkedLead?.sourceChannel ?? 'direct';
      return resolvedChannel === channel;
    });

    const paidOrders = channelOrders.filter((o) => o.depositPaidKes > 0 || o.paymentMethod === 'credit_14d').length;
    const verifiedRevenueKes = channelOrders.reduce((sum, o) => sum + o.totalAgreedKes, 0);

    return {
      channel,
      label,
      leadsCount: channelLeads.length,
      visitsBooked,
      paidOrders,
      verifiedRevenueKes,
    };
  });
}

export function buildDailyOwnerPulseDigest(repo: AtelierRepository = db) {
  const state = repo.getRawState();
  const activeLeads = state.leads.filter((l) => l.status !== 'lost');
  const pipelineValueKes = activeLeads.reduce((sum, l) => sum + Math.round((l.estMinKes + l.estMaxKes) / 2), 0);
  const claimedCount = activeLeads.filter((l) => Boolean(l.claimedAt) || l.status !== 'new').length;
  const breachedCount = state.leads.filter(
    (l) => l.slaEscalatedAt || (l.status === 'new' && Date.now() - new Date(l.createdAt).getTime() > 15 * 60_000)
  ).length;
  const mpesaCollectedKes = state.mpesaTransactions
    .filter((t) => t.status === 'completed')
    .reduce((sum, t) => sum + t.amountKes, 0);
  const lowRolls = state.fabricRolls.filter((r) => r.availableMeters - r.reservedMeters < 6.0);

  return {
    timestampEat: '20:00 EAT',
    totalQuotes: activeLeads.length,
    pipelineValueKes,
    claimedCount,
    breachedCount,
    mpesaCollectedKes,
    lowRollsCount: lowRolls.length,
    lowRollCodes: lowRolls.map((r) => `${r.rollCode} (${(r.availableMeters - r.reservedMeters).toFixed(1)}m)`),
    whatsappDigestText: [
      `AL-NOOR ATELIER — 8:00 PM EAT OWNER PULSE`,
      `• Active Quotes: ${activeLeads.length} (Est. KES ${pipelineValueKes.toLocaleString()})`,
      `• Staff SLA: ${claimedCount} Claimed | ${breachedCount} Breached (>15m)`,
      `• M-Pesa Collected: KES ${mpesaCollectedKes.toLocaleString()}`,
      `• Low Stock Rolls (<6m): ${lowRolls.length} [${lowRolls.map((r) => r.rollCode).join(', ') || 'None'}]`,
    ].join('\n'),
  };
}
