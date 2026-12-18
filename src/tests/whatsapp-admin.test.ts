import { beforeEach, describe, expect, it } from 'vitest';
import { ingestWhatsAppCatalogMessage } from '../lib/ai/catalog-parser.ts';
import { handleWhatsAppAdminMessage } from '../lib/ai/whatsapp-admin-router.ts';
import { db } from '../lib/db/repository.ts';

describe('WhatsApp Admin Bot — Multi-Photo & Natural Text Variations', () => {
  beforeEach(() => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
  });

  it('1. Handles "Turkish velvet curtains 1800metres new stock, installation example pics are above" with 2 photos cleanly', async () => {
    const res = await ingestWhatsAppCatalogMessage(
      'Turkish velvet curtains 1800metres new stock, installation example pics are above',
      {
        repo: db,
        images: [
          { name: 'velvet_swatch.jpg', dataUrl: 'data:image/png;base64,SWATCH', roleHint: 'product' },
          { name: 'kilimani_install.jpg', dataUrl: 'data:image/png;base64,INSTALL', roleHint: 'installation' },
        ],
      }
    );

    expect(res.parsed.totalMeters).toBe(1800);
    expect(res.parsed.rollCount).toBe(60); // 1800m / 30m per roll
    expect(res.parsed.hasInstallationExamples).toBe(true);
    // Missing KES/m retail price -> blocked safely until admin replies with KES price
    expect(res.whatsappConfirmationCard.statusLabel).toBe('BLOCKED_MISSING_PRICE');
    expect(res.attachedImagesCount).toBe(2);
    expect(res.whatsappConfirmationCard.body).toContain('1800m');
  });

  it('2. Completes 2-step WhatsApp reply when admin replies with KES price ("1850") and routes installation photo to Lookbook', async () => {
    const pendingText = 'Turkish velvet curtains 1800metres new stock, installation example pics are above';
    const images = [
      { name: 'velvet_swatch.jpg', dataUrl: 'data:image/png;base64,SWATCH' },
      { name: 'kilimani_install.jpg', dataUrl: 'data:image/png;base64,INSTALL' },
    ];

    const reply = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100', // Owner Abdi Noor
      text: '1850',
      pendingDraftText: pendingText,
      images,
    });

    expect(reply.authorized).toBe(true);
    expect(reply.catalogTrace?.parsed.retailPriceKes).toBe(1850);
    expect(reply.catalogTrace?.parsed.rollCount).toBe(60);
    expect(reply.catalogTrace?.savedFabric?.media.uploadedPhotoUrl).toBe('data:image/png;base64,SWATCH');
    expect(reply.catalogTrace?.savedInstallation?.uploadedImageUrl).toBe('data:image/png;base64,INSTALL');
  });

  it('3. Handles natural price variations ("@ 1800/m") without "retail" keyword & full admin commands (pulse, stock, price)', async () => {
    const directRes = await ingestWhatsAppCatalogMessage(
      'New Turkish velvet curtains @ 1800/m, 20 rolls arrived, installation example pic attached',
      { repo: db }
    );
    expect(directRes.parsed.retailPriceKes).toBe(1800);
    expect(directRes.parsed.rollCount).toBe(20);
    expect(directRes.savedFabric).not.toBeNull();

    const pulseRes = await handleWhatsAppAdminMessage({ senderPhone: '0722884100', text: 'pulse' });
    expect(pulseRes.commandType).toBe('OWNER_PULSE');
    expect(pulseRes.replyText).toContain('M-Pesa Collected');

    const stockRes = await handleWhatsAppAdminMessage({ senderPhone: '0722884100', text: 'stock TRK-104' });
    expect(stockRes.commandType).toBe('STOCK_CHECK');
    expect(stockRes.replyText).toContain('TRK-104');

    const unauthRes = await handleWhatsAppAdminMessage({ senderPhone: '0799000111', text: 'pulse' });
    expect(unauthRes.authorized).toBe(false);
  });

  it('4. Handles conversational "I want to change prices of some curtains" -> numbered list -> multi-turn update', async () => {
    // Turn 1: Conversational intent under timeout fallback
    const t1 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'I want to change prices of some curtains',
      simulateFault: 'timeout',
    });

    expect(t1.authorized).toBe(true);
    expect(t1.commandType).toBe('UPDATE_PRICE');
    expect(t1.intentStage).toBe('deterministic_regex_fallback');
    expect(t1.awaitingFollowUp).toBe(true);
    expect(t1.replyText).toContain('TRK-104');

    // Turn 2: Natural batch follow-up using numbered index & SKU
    const t2 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '1 to 2150 and TRK-104 2050',
      simulateFault: 'timeout',
    });

    expect(t2.commandType).toBe('UPDATE_PRICE');
    expect(t2.intentStage).toBe('session_followup');
    expect(t2.awaitingFollowUp).toBe(false);
    expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2050);
  });

  it('5. Handles natural stock, M-Pesa, SLA, and cargo dispatch queries + Gemini LLM intent override', async () => {
    // Natural velvet stock inquiry -> Turn 2 drill-down
    const stock1 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'How many meters of velvet curtains do we have left?',
      simulateFault: 'timeout',
    });
    expect(stock1.commandType).toBe('STOCK_CHECK');
    expect(stock1.awaitingFollowUp).toBe(true);

    const stock2 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '1',
      simulateFault: 'timeout',
    });
    expect(stock2.commandType).toBe('STOCK_CHECK');
    expect(stock2.intentStage).toBe('session_followup');
    expect(stock2.replyText).toContain('unreserved');

    // Natural M-Pesa & SLA phrasing
    const sales = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'How much M-Pesa did we make today?',
      simulateFault: 'timeout',
    });
    expect(sales.commandType).toBe('OWNER_PULSE');

    const sla = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Are any salesmen slacking on unclaimed quotes?',
      simulateFault: 'timeout',
    });
    expect(sla.commandType).toBe('SLA_SWEEP');

    // Conversational cargo waybill flow
    const wb1 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Which orders need cargo dispatch?',
      simulateFault: 'timeout',
    });
    expect(wb1.commandType).toBe('DISPATCH_WAYBILL');
    expect(wb1.awaitingFollowUp).toBe(true);

    const wb2 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '1 Easy Coach KDM 482Q 0722654321',
      simulateFault: 'timeout',
    });
    expect(wb2.commandType).toBe('DISPATCH_WAYBILL');
    expect(wb2.replyText).toContain('Easy Coach');

    // Gemini LLM override intent classifier
    const geminiIntent = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'please tweak the pricing on our sheer line',
      intentLlmOverride: async () =>
        JSON.stringify({
          intent: 'UPDATE_PRICE',
          fabricQuery: 'sheer',
          confidence: 0.96,
        }),
    });
    expect(geminiIntent.intentStage).toBe('llm_gemini');
    expect(geminiIntent.commandType).toBe('UPDATE_PRICE');
    expect(geminiIntent.awaitingFollowUp).toBe(true);
  });
});
