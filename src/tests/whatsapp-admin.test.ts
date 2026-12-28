import { beforeEach, describe, expect, it } from 'vitest';
import { ingestWhatsAppCatalogMessage } from '../lib/ai/catalog-parser.ts';
import {
  clearWhatsAppAdminSessions,
  findPossibleDuplicateFabric,
  handleWhatsAppAdminMessage,
} from '../lib/ai/whatsapp-admin-router.ts';
import { buildMetaInteractiveObject } from '../lib/integrations/whatsapp-client.ts';
import { db } from '../lib/db/repository.ts';

describe('WhatsApp Admin Bot — Multi-Photo & Natural Text Variations', () => {
  beforeEach(() => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
    clearWhatsAppAdminSessions(db);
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
    expect(res.whatsappConfirmationCard.body).toContain('60 rolls × 30m = 1,800m');
  });

  it('2. Completes 2-step WhatsApp reply when admin replies with KES price ("1850"), confirms, and routes installation photo to Lookbook', async () => {
    const pendingText = 'Turkish velvet curtains 1800metres new stock, installation example pics are above';
    const images = [
      { name: 'velvet_swatch.jpg', dataUrl: 'data:image/png;base64,SWATCH' },
      { name: 'kilimani_install.jpg', dataUrl: 'data:image/png;base64,INSTALL' },
    ];
    const beforeFabrics = db.listFabrics(true).length;

    const preview = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100', // Owner Abdi Noor
      text: '1850',
      pendingDraftText: pendingText,
      images,
    });

    expect(preview.authorized).toBe(true);
    expect(preview.awaitingFollowUp).toBe(true);
    expect(preview.interactive?.kind).toBe('buttons');
    expect(preview.catalogTrace?.parsed.retailPriceKes).toBe(1850);
    expect(preview.catalogTrace?.parsed.rollCount).toBe(60);
    expect(db.listFabrics(true).length).toBe(beforeFabrics); // Zero writes before confirm!

    const reply = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'confirm',
      interactiveReplyId: 'np_confirm_publish',
    });

    expect(reply.awaitingFollowUp).toBe(false);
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

  it('6. Handles general business prompts via live-ledger GENERAL_INQUIRY while keeping greetings/emojis on HELP', async () => {
    const balances = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Who owes us balances right now?',
      simulateFault: 'timeout',
    });
    expect(balances.authorized).toBe(true);
    expect(balances.commandType).toBe('GENERAL_INQUIRY');
    expect(balances.replyText).toContain('Active order book');

    const kilimani = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'How is Kilimani looking?',
      simulateFault: 'timeout',
    });
    expect(kilimani.commandType).toBe('GENERAL_INQUIRY');
    expect(kilimani.replyText).toContain('Top estates');

    const fundiFloor = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Which fundi tickets are still pending?',
      simulateFault: 'timeout',
    });
    expect(fundiFloor.commandType).toBe('GENERAL_INQUIRY');
    expect(fundiFloor.replyText).toContain('Tailoring floor');

    const retailVsWholesale = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Compare retail vs wholesale',
      simulateFault: 'timeout',
    });
    expect(retailVsWholesale.commandType).toBe('GENERAL_INQUIRY');
    expect(retailVsWholesale.replyText).toContain('Wholesale / B2B');

    const openPrompt = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Give me an executive overview of what matters today',
      simulateFault: 'timeout',
    });
    expect(openPrompt.commandType).toBe('GENERAL_INQUIRY');
    expect(openPrompt.replyText).toContain('Top priorities');

    const greeting = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'hi',
      simulateFault: 'timeout',
    });
    expect(greeting.commandType).toBe('HELP');
    expect(greeting.replyText).toContain('Ask anything');

    const emojiOnly = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '👍👍',
      simulateFault: 'timeout',
    });
    expect(emojiOnly.commandType).toBe('HELP');
  });

  it('7. Routes what-if math, cross-table questions, and Swahili drafting to GENERAL_INQUIRY without unintended mutations', async () => {
    const whatIf = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'What if we drop TRK-104 price by 150, what is our margin?',
      simulateFault: 'timeout',
    });
    expect(whatIf.commandType).toBe('GENERAL_INQUIRY');
    expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(1850); // Never mutated!
    expect(whatIf.replyText).toContain('TRK-104');

    const swahiliDraft = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Write a polite payment reminder to Amina for #ORD-8821 in Kiswahili',
      simulateFault: 'timeout',
    });
    expect(swahiliDraft.commandType).toBe('GENERAL_INQUIRY');
    expect(swahiliDraft.replyText).toContain('#ORD-8821');

    const crossTable = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Which fabric has the highest stock and which orders have balances over 50000?',
      simulateFault: 'timeout',
    });
    expect(crossTable.commandType).toBe('GENERAL_INQUIRY');
  });

  it('8. Formats low-stock replies clearly with curtain names and deduplicated flagged SKUs', async () => {
    const raw = db.getRawState();
    const baseFab = raw.fabrics[0];
    for (let i = 0; i < 3; i++) {
      raw.fabrics.push({
        ...baseFab,
        id: `dup-est-${i}`,
        sku: 'EST-501',
        name: 'Eastleigh Ottoman Cream',
        lowStockManual: true,
      });
    }

    const r = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'What curtans are low stocked',
      simulateFault: 'timeout',
    });
    expect(r.commandType).toBe('STOCK_CHECK');
    expect(r.replyText).toContain('*Low Stock Alert*');
    expect(r.replyText).toContain('LIN-140-R02');
    expect(r.replyText).toContain('marked low manually');
    const estMatches = r.replyText.match(/EST-501/g) ?? [];
    expect(estMatches.length).toBe(1);
  });

  it('9. Routes customer debt questions to GENERAL_INQUIRY (never STOCK_CHECK) and targets exact recipient in Kiswahili reminders', async () => {
    const oweRes = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'How much does Amina Hassan owe',
      simulateFault: 'timeout',
    });
    expect(oweRes.commandType).toBe('GENERAL_INQUIRY');
    expect(oweRes.replyText).toContain('Amina Hassan');
    expect(oweRes.replyText).toContain('#ORD-8821');
    expect(oweRes.replyText).toContain('26,500');
    expect(oweRes.replyText).not.toContain('Live Atelier Stock Summary');

    const aminRes = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Write a polite reminder to Amin in Kiswahili',
      simulateFault: 'timeout',
    });
    expect(aminRes.commandType).toBe('GENERAL_INQUIRY');
    expect(aminRes.replyText).toContain('Amin');
    expect(aminRes.replyText).not.toContain('#ORD-8821');
    expect(aminRes.replyText).not.toContain('Amina');

    const brianRes = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Write a polite reminder to Brian in Kiswahili',
      simulateFault: 'timeout',
    });
    expect(brianRes.commandType).toBe('GENERAL_INQUIRY');
    expect(brianRes.replyText).toContain('Brian');

    const stockStillWorks = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'How much velvet stock do we have left?',
      simulateFault: 'timeout',
    });
    expect(stockStillWorks.commandType).toBe('STOCK_CHECK');
  });

  it('10. Former keyword-trap natural questions route to GENERAL_INQUIRY instead of rigid templates', async () => {
    const prompts = [
      'List unpaid customers',
      'What tasks are left today?',
      'Do we have any urgent deliveries?',
      'How many orders closed this month?',
      'Did we get M-Pesa from Westlands?',
      'Which fabric makes the most sales?',
      'Which orders are waiting for a driver?',
      'Should we spend more on TikTok or Google?',
    ];
    for (const text of prompts) {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: '0722884100',
        text,
        simulateFault: 'timeout',
      });
      expect(r.commandType, `Prompt "${text}" should route to GENERAL_INQUIRY`).toBe('GENERAL_INQUIRY');
    }
  });

  it('11. Admin WhatsApp previews new product arrival before publishing, keeps exact proposed SKU, and publishes on confirm', async () => {
    const beforeCount = db.listFabrics(true).length;
    const preview = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Seashell embossed Curtain, 1950/m, 10 rolls',
      simulateFault: 'timeout',
    });
    expect(preview.commandType).toBe('ADD_PRODUCT');
    expect(preview.awaitingFollowUp).toBe(true);
    expect(preview.replyText).toContain('Confirm New Curtain Before Publishing');
    expect(preview.interactive?.kind).toBe('buttons');
    const proposedSku = preview.catalogTrace?.parsed.sku;
    expect(proposedSku).toBeTruthy();
    expect(db.listFabrics(true).length).toBe(beforeCount); // Zero DB write on preview!

    const res = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'confirm',
      simulateFault: 'timeout',
    });
    expect(res.commandType).toBe('ADD_PRODUCT');
    expect(res.awaitingFollowUp).toBe(false);
    expect(res.replyText).toContain('New Arrival Published Live!');
    expect(res.replyText).toContain('Seashell embossed Curtain');
    expect(res.replyText).toContain('KES 1,950');
    expect(res.replyText).toContain('10 rolls');
    expect(res.catalogTrace?.savedFabric?.sku).toBe(proposedSku); // Exact SKU preserved!
    expect(db.listFabrics(true).length).toBe(beforeCount + 1);
  });

  it('12. "add stock" presents a structured 2-path menu (Existing Curtain Rolls vs Brand-New Curtain) with confirm step', async () => {
    const res = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'add stock',
      simulateFault: 'timeout',
    });
    expect(res.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(res.awaitingFollowUp).toBe(true);
    expect(res.interactive?.kind).toBe('buttons');
    expect(res.replyText).toContain('Add rolls to an existing curtain');
    expect(res.replyText).toContain('Add a brand-new curtain');

    // Choose 1 -> picker of existing curtains
    const pickList = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '1',
      simulateFault: 'timeout',
    });
    expect(pickList.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(pickList.awaitingFollowUp).toBe(true);
    expect(pickList.interactive?.kind).toBe('list');
    expect(pickList.replyText).toContain('Which curtain received new stock?');

    const beforeFabrics = db.listFabrics(true).length;
    const beforeRolls = db.listRolls(db.getFabricBySku('TRK-104')!.id).length;

    // Pick TRK-104 with 3 rolls -> mandatory confirm card (no DB write yet)
    const preview = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'TRK-104 3 rolls',
      simulateFault: 'timeout',
    });
    expect(preview.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(preview.awaitingFollowUp).toBe(true);
    expect(preview.replyText).toContain('Confirm Stock Addition');
    expect(db.listRolls(db.getFabricBySku('TRK-104')!.id).length).toBe(beforeRolls);

    const done = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'confirm',
      simulateFault: 'timeout',
    });
    expect(done.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(done.awaitingFollowUp).toBe(false);
    expect(done.replyText).toContain('Stock Added — Existing Curtain');
    expect(done.replyText).toContain('TRK-104');
    expect(done.replyText).toContain('+3 rolls × 30m = *+90m*');
    expect(db.listFabrics(true).length).toBe(beforeFabrics); // no duplicate fabric!
    expect(db.listRolls(db.getFabricBySku('TRK-104')!.id).length).toBe(beforeRolls + 3);
  });

  it('13. Direct 1-step "add 3 rolls to TRK-104" and custom meters/lot "add 3 rolls 35m each to BLK-201 lot B26" require confirm then append sequentially', async () => {
    const trk = db.getFabricBySku('TRK-104')!;
    const beforeTrkCount = db.listRolls(trk.id).length;
    const beforeFabricsCount = db.listFabrics(true).length;

    const p1 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'add 3 rolls to TRK-104',
      simulateFault: 'timeout',
    });
    expect(p1.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(p1.awaitingFollowUp).toBe(true);
    expect(p1.replyText).toContain('Confirm Stock Addition');
    expect(db.listRolls(trk.id).length).toBe(beforeTrkCount);

    const r1 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'confirm',
      simulateFault: 'timeout',
    });
    expect(r1.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(r1.awaitingFollowUp).toBe(false);
    expect(r1.replyText).toContain('Stock Added — Existing Curtain');
    expect(r1.replyText).toContain('+90m');
    expect(db.listFabrics(true).length).toBe(beforeFabricsCount);
    expect(db.listRolls(trk.id).length).toBe(beforeTrkCount + 3);

    const blk = db.getFabricBySku('BLK-201')!;
    const beforeBlkCount = db.listRolls(blk.id).length;
    const p2 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'add 3 rolls 35m each to BLK-201 lot B26',
      simulateFault: 'timeout',
    });
    expect(p2.awaitingFollowUp).toBe(true);
    expect(db.listRolls(blk.id).length).toBe(beforeBlkCount);

    const r2 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'confirm',
      simulateFault: 'timeout',
    });
    expect(r2.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(r2.replyText).toContain('× 35m = *+105m*');
    expect(r2.replyText).toContain('B26');
    expect(db.listRolls(blk.id).length).toBe(beforeBlkCount + 3);
    const addedBlkRolls = db.listRolls(blk.id).slice(-3);
    expect(addedBlkRolls.every((r) => r.initialMeters === 35 && r.dyeLot === 'B26')).toBe(true);
  });

  it('14. Partial "add 3 rolls" prompts for which existing curtain, previews on SKU reply, and commits on confirm', async () => {
    const trk = db.getFabricBySku('TRK-104')!;
    const beforeRolls = db.listRolls(trk.id).length;

    const r1 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'add 3 rolls',
      simulateFault: 'timeout',
    });
    expect(r1.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(r1.awaitingFollowUp).toBe(true);
    expect(r1.replyText).toContain('(+3 rolls)');

    const preview = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'TRK-104',
      simulateFault: 'timeout',
    });
    expect(preview.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(preview.awaitingFollowUp).toBe(true);
    expect(preview.replyText).toContain('Confirm Stock Addition');
    expect(db.listRolls(trk.id).length).toBe(beforeRolls);

    const r2 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'confirm',
      simulateFault: 'timeout',
    });
    expect(r2.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(r2.awaitingFollowUp).toBe(false);
    expect(db.listRolls(trk.id).length).toBe(beforeRolls + 3);
  });

  it('15. Menu option 2 guides brand-new curtain creation, previews after details are provided, and publishes on confirm', async () => {
    await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'add stock',
      simulateFault: 'timeout',
    });
    const guide = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '2',
      simulateFault: 'timeout',
    });
    expect(guide.commandType).toBe('ADD_PRODUCT');
    expect(guide.awaitingFollowUp).toBe(true);
    expect(guide.replyText).toContain('Add Brand-New Curtain');

    const beforeFabrics = db.listFabrics(true).length;
    const partial = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Seashell embossed Curtain',
      simulateFault: 'timeout',
    });
    expect(partial.commandType).toBe('ADD_PRODUCT');
    expect(partial.awaitingFollowUp).toBe(true);
    expect(partial.catalogTrace?.whatsappConfirmationCard.statusLabel).toBe('BLOCKED_MISSING_PRICE_AND_STOCK');
    expect(db.listFabrics(true).length).toBe(beforeFabrics); // no write before confirmation

    const preview = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '1950/m, 10 rolls',
      simulateFault: 'timeout',
    });
    expect(preview.commandType).toBe('ADD_PRODUCT');
    expect(preview.awaitingFollowUp).toBe(true);
    expect(preview.replyText).toContain('Confirm New Curtain Before Publishing');
    expect(db.listFabrics(true).length).toBe(beforeFabrics); // still zero DB writes!

    const completed = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'confirm',
      simulateFault: 'timeout',
    });
    expect(completed.commandType).toBe('ADD_PRODUCT');
    expect(completed.awaitingFollowUp).toBe(false);
    expect(completed.replyText).toContain('New Arrival Published Live!');
    expect(completed.replyText).toContain('Seashell embossed Curtain');
    expect(completed.replyText).toContain('KES 1,950');
    expect(completed.replyText).toContain('10 rolls');
    expect(db.listFabrics(true).length).toBe(beforeFabrics + 1);
  });

  it('16. Existing-curtain name match ("add 2 rolls to Bursa Heavy Velvet") previews and adds rolls on confirm without duplicate SKU', async () => {
    const trk = db.getFabricBySku('TRK-104')!;
    const beforeFabrics = db.listFabrics(true).length;
    const beforeRolls = db.listRolls(trk.id).length;

    const preview = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'add 2 rolls to Bursa Heavy Velvet',
      simulateFault: 'timeout',
    });
    expect(preview.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(preview.awaitingFollowUp).toBe(true);
    expect(preview.replyText).toContain('Confirm Stock Addition');
    expect(db.listRolls(trk.id).length).toBe(beforeRolls);

    const r = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'confirm',
      simulateFault: 'timeout',
    });
    expect(r.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(r.awaitingFollowUp).toBe(false);
    expect(r.replyText).toContain('TRK-104');
    expect(r.replyText).toContain('+2 rolls × 30m = *+60m*');
    expect(db.listFabrics(true).length).toBe(beforeFabrics);
    expect(db.listRolls(trk.id).length).toBe(beforeRolls + 2);
  });

  it('17. buildMetaInteractiveObject enforces Meta Cloud API limits for buttons and list pickers', () => {
    const btnObj = buildMetaInteractiveObject('x'.repeat(1200), {
      kind: 'buttons',
      footer: 'f'.repeat(80),
      buttons: [
        { id: 'b1', title: 'This button title exceeds twenty chars' },
        { id: 'b2', title: 'Second' },
        { id: 'b3', title: 'Third' },
        { id: 'b4', title: 'Fourth dropped' },
      ],
    }) as {
      type: string;
      body: { text: string };
      footer: { text: string };
      action: { buttons: Array<{ reply: { id: string; title: string } }> };
    };
    expect(btnObj.type).toBe('button');
    expect(btnObj.body.text.length).toBe(1024);
    expect(btnObj.footer.text.length).toBe(60);
    expect(btnObj.action.buttons.length).toBe(3);
    expect(btnObj.action.buttons[0].reply.title.length).toBe(20);

    const listObj = buildMetaInteractiveObject('Pick one:', {
      kind: 'list',
      buttonLabel: 'Select a super long button label',
      sectionTitle: 'Section title longer than twenty four characters',
      rows: Array.from({ length: 14 }, (_, i) => ({
        id: `row_${i}`,
        title: `Row ${i} title exceeds twenty four chars`,
        description: `Desc ${i} `.repeat(15),
      })),
    }) as {
      type: string;
      action: {
        button: string;
        sections: Array<{ title: string; rows: Array<{ title: string; description: string }> }>;
      };
    };
    expect(listObj.type).toBe('list');
    expect(listObj.action.button.length).toBe(20);
    expect(listObj.action.sections[0].title.length).toBe(24);
    expect(listObj.action.sections[0].rows.length).toBe(10);
    expect(listObj.action.sections[0].rows[0].title.length).toBe(24);
    expect(listObj.action.sections[0].rows[0].description.length).toBe(72);
  });

  it('18. Native interactive button/list flow supports inv_change_qty loop with zero writes until inv_confirm_rolls', async () => {
    const trk = db.getFabricBySku('TRK-104')!;
    const beforeRolls = db.listRolls(trk.id).length;

    const menu = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'add stock',
      simulateFault: 'timeout',
    });
    expect(menu.interactive?.kind).toBe('buttons');

    const picker = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Add Rolls',
      interactiveReplyId: 'inv_mode_existing',
      simulateFault: 'timeout',
    });
    expect(picker.interactive?.kind).toBe('list');

    const picked = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'TRK-104 Bursa',
      interactiveReplyId: 'inv_pick:TRK-104',
      simulateFault: 'timeout',
    });
    expect(picked.awaitingFollowUp).toBe(true);
    expect(picked.replyText).toContain('How many new rolls');

    const preview1 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '3 rolls',
      simulateFault: 'timeout',
    });
    expect(preview1.interactive?.kind).toBe('buttons');
    expect(preview1.replyText).toContain('+3 rolls');
    expect(db.listRolls(trk.id).length).toBe(beforeRolls);

    const changeQty = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Change Qty',
      interactiveReplyId: 'inv_change_qty',
      simulateFault: 'timeout',
    });
    expect(changeQty.awaitingFollowUp).toBe(true);
    expect(db.listRolls(trk.id).length).toBe(beforeRolls);

    const preview2 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '4 rolls',
      simulateFault: 'timeout',
    });
    expect(preview2.replyText).toContain('+4 rolls');
    expect(db.listRolls(trk.id).length).toBe(beforeRolls);

    const saved = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Confirm & Save',
      interactiveReplyId: 'inv_confirm_rolls',
      simulateFault: 'timeout',
    });
    expect(saved.awaitingFollowUp).toBe(false);
    expect(saved.replyText).toContain('Stock Added — Existing Curtain');
    expect(saved.replyText).toContain('+4 rolls');
    expect(db.listRolls(trk.id).length).toBe(beforeRolls + 4);
  });

  it('19. New curtain np_edit_price loop updates preview price before publishing on np_confirm_publish', async () => {
    const beforeCount = db.listFabrics(true).length;

    const preview1 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Seashell embossed Curtain, 1950/m, 8 rolls',
      simulateFault: 'timeout',
    });
    expect(preview1.awaitingFollowUp).toBe(true);
    expect(preview1.replyText).toContain('KES 1,950/m');
    expect(db.listFabrics(true).length).toBe(beforeCount);

    const editPrompt = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Edit Price',
      interactiveReplyId: 'np_edit_price',
      simulateFault: 'timeout',
    });
    expect(editPrompt.awaitingFollowUp).toBe(true);
    expect(db.listFabrics(true).length).toBe(beforeCount);

    const preview2 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '2150',
      simulateFault: 'timeout',
    });
    expect(preview2.awaitingFollowUp).toBe(true);
    expect(preview2.replyText).toContain('KES 2,150/m');
    expect(db.listFabrics(true).length).toBe(beforeCount);

    const published = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Confirm & Publish',
      interactiveReplyId: 'np_confirm_publish',
      simulateFault: 'timeout',
    });
    expect(published.awaitingFollowUp).toBe(false);
    expect(published.replyText).toContain('KES 2,150');
    expect(published.catalogTrace?.savedFabric?.retailPriceKes).toBe(2150);
    expect(db.listFabrics(true).length).toBe(beforeCount + 1);
  });

  it('20. Duplicate-name detection offers dup_add_existing:TRK-104 and dup_create_new paths safely', async () => {
    const trk = db.getFabricBySku('TRK-104')!;
    const beforeFabrics = db.listFabrics(true).length;
    const beforeRolls = db.listRolls(trk.id).length;

    expect(findPossibleDuplicateFabric('Bursa Velvet', undefined, db)?.sku).toBe('TRK-104');

    // Path A: Divert duplicate to existing TRK-104 -> confirm add rolls (no new SKU)
    const warnA = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Bursa Velvet, 1950/m, 4 rolls',
      simulateFault: 'timeout',
    });
    expect(warnA.awaitingFollowUp).toBe(true);
    expect(warnA.replyText).toContain('Possible Duplicate Curtain Detected');
    expect(warnA.replyText).toContain('TRK-104');
    expect(warnA.interactive?.kind).toBe('buttons');
    expect(db.listFabrics(true).length).toBe(beforeFabrics);

    const diverted = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Add to TRK-104',
      interactiveReplyId: 'dup_add_existing:TRK-104',
      simulateFault: 'timeout',
    });
    expect(diverted.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(diverted.awaitingFollowUp).toBe(true);
    expect(diverted.replyText).toContain('Confirm Stock Addition');
    expect(db.listRolls(trk.id).length).toBe(beforeRolls);

    const added = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Confirm & Save',
      interactiveReplyId: 'inv_confirm_rolls',
      simulateFault: 'timeout',
    });
    expect(added.awaitingFollowUp).toBe(false);
    expect(db.listFabrics(true).length).toBe(beforeFabrics);
    expect(db.listRolls(trk.id).length).toBe(beforeRolls + 4);

    // Path B: Override duplicate with dup_create_new -> confirm new curtain card -> publish
    const warnB = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Bursa Velvet, 1950/m, 4 rolls',
      simulateFault: 'timeout',
    });
    expect(warnB.replyText).toContain('Possible Duplicate Curtain Detected');

    const newPreview = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Create New',
      interactiveReplyId: 'dup_create_new',
      simulateFault: 'timeout',
    });
    expect(newPreview.commandType).toBe('ADD_PRODUCT');
    expect(newPreview.awaitingFollowUp).toBe(true);
    expect(newPreview.replyText).toContain('Confirm New Curtain Before Publishing');
    expect(db.listFabrics(true).length).toBe(beforeFabrics);

    const created = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Confirm & Publish',
      interactiveReplyId: 'np_confirm_publish',
      simulateFault: 'timeout',
    });
    expect(created.awaitingFollowUp).toBe(false);
    expect(db.listFabrics(true).length).toBe(beforeFabrics + 1);
  });

  it('21. Captionless photo upload after New Curtain immediately acknowledges, accumulates multiple photos, and publishes with photo attached', async () => {
    const start = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'New Curtain',
      interactiveReplyId: 'inv_mode_new',
      simulateFault: 'timeout',
    });
    expect(start.commandType).toBe('ADD_PRODUCT');
    expect(start.awaitingFollowUp).toBe(true);

    // Send photo #1 with NO caption
    const photo1 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '',
      images: [{ name: 'seashell-1.jpg', dataUrl: 'https://res.cloudinary.com/demo/image/upload/seashell-1.jpg' }],
      simulateFault: 'timeout',
    });
    expect(photo1.commandType).toBe('ADD_PRODUCT');
    expect(photo1.awaitingFollowUp).toBe(true);
    expect(photo1.replyText).toContain('Photo received!');
    expect(photo1.replyText).toContain('1 photo attached');
    expect(photo1.interactive?.kind).toBe('buttons');

    // Send photo #2 with NO caption -> accumulates
    const photo2 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '',
      images: [{ name: 'seashell-2.jpg', dataUrl: 'https://res.cloudinary.com/demo/image/upload/seashell-2.jpg' }],
      simulateFault: 'timeout',
    });
    expect(photo2.replyText).toContain('2 photos attached');

    // Now send text details -> preview card attaches both photos & keeps exact name
    const preview = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Seashell Embossed Velvet, cream, 1950/m, 10 rolls',
      simulateFault: 'timeout',
    });
    expect(preview.commandType).toBe('ADD_PRODUCT');
    expect(preview.awaitingFollowUp).toBe(true);
    expect(preview.replyText).toContain('Confirm New Curtain Before Publishing');
    expect(preview.replyText).toContain('Seashell Embossed Velvet');
    expect(preview.replyText).not.toContain('New curtain stock photo');
    expect(preview.catalogTrace?.attachedImagesCount).toBe(2);

    const published = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Confirm & Publish',
      interactiveReplyId: 'np_confirm_publish',
      simulateFault: 'timeout',
    });
    expect(published.awaitingFollowUp).toBe(false);
    expect(published.catalogTrace?.savedFabric?.media.uploadedPhotoUrl).toBe(
      'https://res.cloudinary.com/demo/image/upload/seashell-1.jpg'
    );
  });

  it('22. Captionless photo during a stale ADD_INVENTORY_ROLLS session still replies "Photo received!" instead of HELP', async () => {
    const stale = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'add stock',
      simulateFault: 'timeout',
    });
    expect(stale.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(stale.awaitingFollowUp).toBe(true);

    const photo = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '',
      images: [{ name: 'forwarded-curtain.jpg', dataUrl: 'https://res.cloudinary.com/demo/image/upload/forwarded-curtain.jpg' }],
      simulateFault: 'timeout',
    });
    expect(photo.commandType).toBe('ADD_PRODUCT');
    expect(photo.awaitingFollowUp).toBe(true);
    expect(photo.replyText).toContain('Photo received!');
    expect(photo.replyText).toContain('1 photo attached');
  });
});
