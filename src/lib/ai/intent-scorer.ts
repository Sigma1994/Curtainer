import type { IntentScore } from '../db/types.ts';

export interface IntentScoreInput {
  notes?: string;
  estate?: string;
  estMaxKes: number;
  windowCount: number;
  maxHeightCm?: number;
}

export interface IntentScoreResult {
  intentScore: IntentScore;
  intentReason: string;
  routeToOwnerVip: boolean;
  latencyMs: number;
}

const B2B_KEYWORDS = ['container', 'rolls', 'wholesale', 'dealer', 'bales', 'kampala', 'mombasa', 'kisumu', 'eldoret', 'mogadishu', 'reseller'];
const HIGH_TICKET_KEYWORDS = ['karen', 'runda', 'airbnb', 'hotel', 'penthouse', 'villa', 'motorized', 'urgent', 'moving friday', 'diplomat', 'embassy'];

export function scoreLeadIntent(input: IntentScoreInput): IntentScoreResult {
  const start = Date.now();
  const haystack = `${input.notes ?? ''} ${input.estate ?? ''}`.toLowerCase();

  const b2bHit = B2B_KEYWORDS.find((kw) => haystack.includes(kw));
  if (b2bHit) {
    return {
      intentScore: 'b2b',
      intentReason: `Trade/B2B signal detected ("${b2bHit}")`,
      routeToOwnerVip: true,
      latencyMs: Date.now() - start,
    };
  }

  const vipKeyword = HIGH_TICKET_KEYWORDS.find((kw) => haystack.includes(kw));
  if (input.estMaxKes >= 80000 || input.windowCount >= 6 || (input.maxHeightCm ?? 0) > 320 || Boolean(vipKeyword)) {
    const reasons: string[] = [];
    if (input.estMaxKes >= 80000) reasons.push(`Est >= KES 80,000`);
    if (input.windowCount >= 6) reasons.push(`${input.windowCount} windows`);
    if ((input.maxHeightCm ?? 0) > 320) reasons.push(`Double-height >320cm`);
    if (vipKeyword) reasons.push(`Signal: "${vipKeyword}"`);

    return {
      intentScore: 'high_ticket',
      intentReason: reasons.join(' · '),
      routeToOwnerVip: true,
      latencyMs: Date.now() - start,
    };
  }

  return {
    intentScore: 'standard',
    intentReason: `Standard residential quote (${input.windowCount} window${input.windowCount === 1 ? '' : 's'})`,
    routeToOwnerVip: false,
    latencyMs: Date.now() - start,
  };
}
