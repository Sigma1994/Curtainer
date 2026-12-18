import { beforeEach, describe, expect, it } from 'vitest';
import { ingestWhatsAppCatalogMessage } from '../lib/ai/catalog-parser.ts';
import { scoreLeadIntent } from '../lib/ai/intent-scorer.ts';
import { db } from '../lib/db/repository.ts';

describe('Phase 3 — Bounded Intelligence Layer & Fault Injection', () => {
  beforeEach(() => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
  });

  it('1. Clean English structured input scores >= 0.90 and is autoPublishEligible', async () => {
    const res = await ingestWhatsAppCatalogMessage(
      'TRK-301 | Sultan Velvet Emerald | Retail 2100 | Wholesale 1150 | 35 rolls | 100% blackout',
      { repo: db }
    );

    expect(res.parsed.sku).toBe('TRK-301');
    expect(res.parsed.retailPriceKes).toBe(2100);
    expect(res.parsed.wholesaleBaseKes).toBe(1150);
    expect(res.parsed.rollCount).toBe(35);
    expect(res.parsed.blackoutRating).toBe(100);
    expect(res.parsed.confidenceScore).toBeGreaterThanOrEqual(0.9);
    expect(res.autoPublishEligible).toBe(true);
    expect(res.savedFabric?.isPublished).toBe(true);
    expect(res.rollsCreated).toBe(35);
  });

  it('2. Swahili / Sheng / Somali-English voice transcript extracts exact SKU, Swahili numerals, and roll counts', async () => {
    const res = await ingestWhatsAppCatalogMessage(
      'Hii ni Turkish velvet beige TRK-205, retail elfu moja mia nane, wholesale 950, rolls arobaini, blackout 100%',
      { repo: db }
    );

    expect(res.parsed.sku).toBe('TRK-205');
    expect(res.parsed.retailPriceKes).toBe(1800);
    expect(res.parsed.wholesaleBaseKes).toBe(950);
    expect(res.parsed.rollCount).toBe(40);
    expect(res.parsed.blackoutRating).toBe(100);
  });

  it('3. LLM timeout & malformed JSON chaos test falls back cleanly in < 50ms, saves draft, returns WhatsApp confirmation card', async () => {
    const timeoutRes = await ingestWhatsAppCatalogMessage(
      'New Turkish velvet olive TRK-209 retail 2000 wholesale 1100 rolls 30 blackout 100%',
      { repo: db, simulateFault: 'timeout', timeoutMs: 40 }
    );
    expect(timeoutRes.timeoutTriggered).toBe(true);
    expect(timeoutRes.stageUsed).toBe('deterministic_regex_fallback');
    expect(timeoutRes.savedFabric?.isPublished).toBe(false);
    expect(timeoutRes.whatsappConfirmationCard.buttons).toEqual(['Publish Now', 'Edit Price', 'Cancel']);

    const malformedRes = await ingestWhatsAppCatalogMessage(
      'New Turkish velvet charcoal TRK-210 retail 1950 wholesale 1050 rolls 20',
      { repo: db, simulateFault: 'malformed_json' }
    );
    expect(malformedRes.stageUsed).toBe('deterministic_regex_fallback');
    expect(malformedRes.latencyMs).toBeLessThan(50);
    expect(malformedRes.savedFabric?.isPublished).toBe(false);
    expect(malformedRes.whatsappConfirmationCard.buttons).toEqual(['Publish Now', 'Edit Price', 'Cancel']);
  });

  it('4. Missing Price Guardrail blocks publishing garbage', async () => {
    const res = await ingestWhatsAppCatalogMessage('TRK-999 velvet nice fabric maybe 15 rolls', { repo: db });
    expect(res.parsed.retailPriceKes).toBeNull();
    expect(res.autoPublishEligible).toBe(false);
    expect(res.savedFabric).toBeNull();
    expect(res.whatsappConfirmationCard.statusLabel).toBe('BLOCKED_MISSING_PRICE');
  });

  it('5. Intent Scorer classifies Airbnb / urgent Kilimani inquiries as high_ticket under 300ms', () => {
    const score = scoreLeadIntent({
      notes: 'Furnishing 6 Airbnbs in Kilimani urgent',
      estate: 'Kilimani',
      estMaxKes: 72000,
      windowCount: 6,
    });
    expect(score.intentScore).toBe('high_ticket');
    expect(score.routeToOwnerVip).toBe(true);
    expect(score.latencyMs).toBeLessThan(300);
  });
});
