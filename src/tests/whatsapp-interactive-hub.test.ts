import { beforeEach, describe, expect, it } from 'vitest';
import { ingestWhatsAppCatalogMessage } from '../lib/ai/catalog-parser.ts';
import {
  clearWhatsAppAdminSessions,
  handleWhatsAppAdminMessage,
  parseAddRollsDetails,
} from '../lib/ai/whatsapp-admin-router.ts';
import { buildMetaInteractiveObject } from '../lib/integrations/whatsapp-client.ts';
import { db, formatRollBreakdown, getFabricStandardRollMeters } from '../lib/db/repository.ts';

const OWNER_PHONE = '0722884100';

function send(
  text: string,
  extra?: { interactiveReplyId?: string }
) {
  return handleWhatsAppAdminMessage({
    senderPhone: OWNER_PHONE,
    text,
    interactiveReplyId: extra?.interactiveReplyId,
    intentLlmOverride: async () => {
      throw new Error('offline_test');
    },
  });
}

describe('WhatsApp Interactive Hub & Multi-Section Pipeline Flows', () => {
  beforeEach(() => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
    clearWhatsAppAdminSessions(db);
  });

  it('builds a Meta-compliant multi-section list capped at 10 total rows with truncated titles/descriptions', () => {
    const payload = buildMetaInteractiveObject('Choose an action', {
      kind: 'list',
      buttonLabel: 'Open Very Long Menu Button Label',
      footer: 'A'.repeat(90),
      sections: [
        {
          title: 'Section One With Very Long Name',
          rows: Array.from({ length: 6 }, (_, i) => ({
            id: `s1_${i}`,
            title: `Row One Number ${i} Very Long Title`,
            description: 'D'.repeat(100),
          })),
        },
        {
          title: 'Section Two With Very Long Name',
          rows: Array.from({ length: 7 }, (_, i) => ({
            id: `s2_${i}`,
            title: `Row Two Number ${i} Very Long Title`,
            description: 'E'.repeat(100),
          })),
        },
      ],
    });

    expect(payload.type).toBe('list');
    const action = payload.action as {
      button: string;
      sections: Array<{ title: string; rows: Array<{ id: string; title: string; description?: string }> }>;
    };
    expect(action.button.length).toBeLessThanOrEqual(20);
    expect((payload.footer as { text: string }).text.length).toBeLessThanOrEqual(60);

    const totalRows = action.sections.reduce((sum, s) => sum + s.rows.length, 0);
    expect(totalRows).toBe(10);
    expect(action.sections).toHaveLength(2);
    expect(action.sections[0].rows).toHaveLength(6);
    expect(action.sections[1].rows).toHaveLength(4);
    for (const sec of action.sections) {
      expect(sec.title.length).toBeLessThanOrEqual(24);
      for (const row of sec.rows) {
        expect(row.title.length).toBeLessThanOrEqual(24);
        if (row.description) expect(row.description.length).toBeLessThanOrEqual(72);
      }
    }
  });

  it('keeps single-section sectionTitle + rows backward-compatible', () => {
    const payload = buildMetaInteractiveObject('Pick a curtain', {
      kind: 'list',
      buttonLabel: 'Select Curtain',
      sectionTitle: 'Live Curtains',
      rows: [
        { id: 'inv_pick:TRK-104', title: 'TRK-104 Sultan Velvet', description: '45m free' },
      ],
    });

    const action = payload.action as {
      button: string;
      sections: Array<{ title: string; rows: Array<{ id: string; title: string }> }>;
    };
    expect(action.button).toBe('Select Curtain');
    expect(action.sections).toHaveLength(1);
    expect(action.sections[0].title).toBe('Live Curtains');
    expect(action.sections[0].rows[0].id).toBe('inv_pick:TRK-104');
  });

  it('returns the 3-section, 10-row Main Menu for typed "menu"/"Menu"/"/menu", "nav_menu", and "help"/"Help"/"/help"', async () => {
    for (const trigger of [
      { text: 'menu' },
      { text: 'Menu' },
      { text: '/menu' },
      { text: 'Main Menu', interactiveReplyId: 'nav_menu' },
      { text: 'help' },
      { text: 'Help' },
      { text: '/help' },
    ]) {
      const res = await send(trigger.text, { interactiveReplyId: trigger.interactiveReplyId });
      expect(res.authorized).toBe(true);
      expect(res.awaitingFollowUp).toBe(false);
      expect(res.interactive?.kind).toBe('list');
      if (res.interactive?.kind !== 'list') throw new Error('Expected list interactive');
      const sections = res.interactive.sections ?? [];
      expect(sections.map((s) => s.title)).toEqual([
        'Stock & Catalog',
        'Orders & Payments',
        'Reports & Alerts',
      ]);
      const rowCount = sections.reduce((sum, s) => sum + s.rows.length, 0);
      expect(rowCount).toBe(10);
      const built = buildMetaInteractiveObject(res.replyText, res.interactive);
      expect(built.type).toBe('list');
    }

    // Mid-session "Help" cancels the pending action and immediately returns the menu list
    const open = await send('Add Rolls', { interactiveReplyId: 'menu_add_rolls' });
    expect(open.awaitingFollowUp).toBe(true);
    const escaped = await send('Help');
    expect(escaped.awaitingFollowUp).toBe(false);
    expect(escaped.interactive?.kind).toBe('list');
    expect(escaped.replyText).toContain('Al-Noor WhatsApp Admin Assistant');
  });

  it('completes the guided Add Rolls pipeline via buttons end-to-end', async () => {
    const fab = db.listFabrics(true)[0];
    const beforeRolls = db.listRolls(fab.id).length;

    const step1 = await send('Add Rolls', { interactiveReplyId: 'menu_add_rolls' });
    expect(step1.interactive?.kind).toBe('list');

    const step2 = await send(fab.sku, { interactiveReplyId: `inv_pick:${fab.sku}` });
    expect(step2.awaitingFollowUp).toBe(true);
    expect(step2.interactive?.kind).toBe('list');
    if (step2.interactive?.kind === 'list') {
      const allRows = (step2.interactive.sections ?? []).flatMap((s) => s.rows);
      expect(allRows.length).toBeLessThanOrEqual(10);
      expect(allRows.some((r) => r.id === `inv_qty:${fab.sku}:3`)).toBe(true);
      expect(allRows.some((r) => r.id === `inv_pick_len:${fab.sku}:50`)).toBe(true);
    }

    const step3 = await send('3 rolls', { interactiveReplyId: `inv_qty:${fab.sku}:3` });
    expect(step3.awaitingFollowUp).toBe(true);
    expect(step3.interactive?.kind).toBe('buttons');
    if (step3.interactive?.kind === 'buttons') {
      expect(step3.interactive.buttons.some((b) => b.id === 'inv_confirm_rolls')).toBe(true);
      expect(step3.interactive.buttons.some((b) => b.id === 'inv_edit_menu')).toBe(true);
    }
    expect(db.listRolls(fab.id).length).toBe(beforeRolls);

    const step4 = await send('Confirm & Save', { interactiveReplyId: 'inv_confirm_rolls' });
    expect(step4.awaitingFollowUp).toBe(false);
    expect(db.listRolls(fab.id).length).toBe(beforeRolls + 3);
    expect(step4.interactive?.kind).toBe('buttons');
    if (step4.interactive?.kind === 'buttons') {
      expect(step4.interactive.buttons.some((b) => b.id === 'nav_menu')).toBe(true);
    }
  });

  it('handles Add Rolls list picker even after session expiry/restart and uses clear "in stock" wording', async () => {
    const step1 = await send('Add Rolls', { interactiveReplyId: 'menu_add_rolls' });
    expect(step1.replyText).toContain('in stock');
    expect(step1.replyText).not.toMatch(/\bfree\b/i);
    if (step1.interactive?.kind === 'list') {
      for (const row of step1.interactive.rows ?? []) {
        expect(row.description).toContain('In stock:');
        expect(row.description).not.toMatch(/\bfree\b/i);
      }
    }

    // Simulate hours passing or server restart clearing in-memory sessions
    clearWhatsAppAdminSessions(db);

    const step2 = await send('TRK-104 Bursa Heavy Velv', { interactiveReplyId: 'inv_pick:TRK-104' });
    expect(step2.commandType).toBe('ADD_INVENTORY_ROLLS');
    expect(step2.awaitingFollowUp).toBe(true);
    expect(step2.replyText).toContain('How many new rolls arrived?');
    expect(step2.replyText).toContain('in stock');
    expect(step2.replyText).not.toMatch(/\bfree\b/i);
    expect(step2.interactive?.kind).toBe('list');
    if (step2.interactive?.kind === 'list') {
      const rows = (step2.interactive.sections ?? []).flatMap((s) => s.rows);
      expect(rows.some((r) => r.id === 'inv_qty:TRK-104:3')).toBe(true);
    }

    // Expired confirmation button responds cleanly instead of hitting general AI inquiry
    clearWhatsAppAdminSessions(db);
    const stale = await send('Confirm & Save', { interactiveReplyId: 'inv_confirm_rolls' });
    expect(stale.commandType).toBe('HELP');
    expect(stale.awaitingFollowUp).toBe(false);
    expect(stale.replyText).toContain('expired');
    expect(stale.interactive?.kind).toBe('buttons');
  });

  it('completes the guided Record Sale pipeline via buttons end-to-end', async () => {
    const fab = db.listFabrics(true).find((f) => f.totalUnreservedMeters >= 15) ?? db.listFabrics(true)[0];
    const beforeFree = fab.totalUnreservedMeters;

    const step1 = await send('Record Sale', { interactiveReplyId: 'menu_record_sale' });
    expect(step1.interactive?.kind).toBe('list');

    const step2 = await send(fab.sku, { interactiveReplyId: `sale_pick:${fab.sku}` });
    expect(step2.awaitingFollowUp).toBe(true);
    expect(step2.interactive?.kind).toBe('list');
    if (step2.interactive?.kind === 'list') {
      const rows = (step2.interactive.sections ?? []).flatMap((s) => s.rows);
      expect(rows.length).toBeLessThanOrEqual(10);
      expect(rows.some((r) => r.id === `sale_qty:${fab.sku}:6`)).toBe(true);
    }

    const step3 = await send('6m', { interactiveReplyId: `sale_qty:${fab.sku}:6` });
    expect(step3.awaitingFollowUp).toBe(true);
    expect(step3.interactive?.kind).toBe('buttons');
    if (step3.interactive?.kind === 'buttons') {
      expect(step3.interactive.buttons.some((b) => b.id === 'sale_confirm')).toBe(true);
      expect(step3.interactive.buttons.some((b) => b.id === 'sale_edit_menu')).toBe(true);
    }

    const step4 = await send('Confirm Deduction', { interactiveReplyId: 'sale_confirm' });
    expect(step4.awaitingFollowUp).toBe(false);
    const afterFab = db.listFabrics(true).find((f) => f.id === fab.id)!;
    expect(afterFab.totalUnreservedMeters).toBeLessThan(beforeFree);
    expect(step4.interactive?.kind).toBe('buttons');
  });

  it('completes Open Orders -> View Order -> Stage Picker -> Set Stage via buttons', async () => {
    const order = db.listOrders().find((o) => o.status !== 'installed' && o.status !== 'cancelled')!;
    expect(order).toBeDefined();

    const listRes = await send('Open Orders', { interactiveReplyId: 'menu_open_orders' });
    expect(listRes.interactive?.kind).toBe('list');

    const viewRes = await send(order.orderCode, { interactiveReplyId: `ord_view:${order.orderCode}` });
    expect(viewRes.replyText).toContain(order.orderCode);
    expect(viewRes.interactive?.kind).toBe('buttons');

    const stageMenu = await send('Update Stage', { interactiveReplyId: `ord_stage_menu:${order.orderCode}` });
    expect(stageMenu.interactive?.kind).toBe('list');

    const setRes = await send('Cutting', { interactiveReplyId: `stage_set:${order.orderCode}:cutting` });
    expect(db.getOrderByToken(order.orderCode)?.status).toBe('cutting');
    expect(setRes.interactive?.kind).toBe('buttons');
  });

  it('completes Record Payment -> Pick Order -> Full/Half Amount button flow', async () => {
    const order = db
      .listOrders()
      .find((o) => o.status !== 'cancelled' && o.totalAgreedKes > o.depositPaidKes)!;
    expect(order).toBeDefined();
    const balance = order.totalAgreedKes - order.depositPaidKes;

    const menuRes = await send('Record Payment', { interactiveReplyId: 'menu_mark_paid' });
    expect(menuRes.interactive?.kind).toBe('list');

    const pickRes = await send(order.orderCode, { interactiveReplyId: `pay_pick:${order.orderCode}` });
    expect(pickRes.interactive?.kind).toBe('buttons');
    if (pickRes.interactive?.kind === 'buttons') {
      expect(pickRes.interactive.buttons.some((b) => b.id === `pay_amt:${order.orderCode}:${balance}`)).toBe(true);
    }

    const payRes = await send(`Full ${balance}`, {
      interactiveReplyId: `pay_amt:${order.orderCode}:${balance}`,
    });
    expect(db.getOrderByToken(order.orderCode)?.depositPaidKes).toBe(order.totalAgreedKes);
    expect(payRes.interactive?.kind).toBe('buttons');
  });

  it('completes Change Price picker -> reply price -> updated live with post-action buttons', async () => {
    const fab = db.listFabrics(true)[0];
    const nextPrice = fab.retailPriceKes + 250;

    const picker = await send('Change prices');
    expect(picker.commandType).toBe('UPDATE_PRICE');
    expect(picker.interactive?.kind).toBe('list');

    const pickRes = await send(fab.sku, { interactiveReplyId: `price_pick:${fab.sku}` });
    expect(pickRes.awaitingFollowUp).toBe(true);
    expect(pickRes.interactive?.kind).toBe('buttons');

    const updateRes = await send(String(nextPrice));
    expect(updateRes.awaitingFollowUp).toBe(false);
    expect(db.getFabricBySku(fab.sku)?.retailPriceKes).toBe(nextPrice);
    expect(updateRes.interactive?.kind).toBe('buttons');
  });

  it('handles Stock Inspect, Low Stock, Dispatch Picker, Pulse, Team, SLA Sweep, and Cancel buttons', async () => {
    const fab = db.listFabrics(true)[0];
    const order = db.listOrders().find((o) => o.status !== 'installed' && o.status !== 'cancelled')!;

    const lowRes = await send('Low Stock', { interactiveReplyId: 'menu_low_stock' });
    expect(lowRes.interactive?.kind).toBe('buttons');

    const stockPick = await send(fab.sku, { interactiveReplyId: `stock_pick:${fab.sku}` });
    expect(stockPick.replyText).toContain(fab.sku);
    expect(stockPick.interactive?.kind).toBe('buttons');

    const dispList = await send('dispatch cargo');
    expect(dispList.commandType).toBe('DISPATCH_WAYBILL');
    expect(dispList.interactive?.kind).toBe('list');

    const dispPick = await send(order.orderCode, { interactiveReplyId: `disp_pick:${order.orderCode}` });
    expect(dispPick.awaitingFollowUp).toBe(true);

    const cancelRes = await send('Cancel', { interactiveReplyId: 'inv_cancel' });
    expect(cancelRes.awaitingFollowUp).toBe(false);
    expect(cancelRes.interactive?.kind).toBe('buttons');

    const pulseRes = await send("Today's Pulse", { interactiveReplyId: 'menu_pulse' });
    expect(pulseRes.interactive?.kind).toBe('buttons');

    const teamRes = await send('Team Scorecard', { interactiveReplyId: 'menu_team' });
    expect(teamRes.interactive?.kind).toBe('buttons');

    const slaRes = await send('SLA Sweep', { interactiveReplyId: 'menu_sla_sweep' });
    expect(slaRes.interactive?.kind).toBe('buttons');
  });

  it('preserves exact per-curtain roll lengths (e.g. 1200m/24 rolls = 50m vs 150m/5 rolls = 30m) across create, restock, and pickers', async () => {
    const trace50 = await ingestWhatsAppCatalogMessage('Silk Gold Curtain, 1200metres, 24 rolls, 1850/m', {
      repo: db,
      simulateFault: 'malformed_json',
      forcePublish: true,
    });
    expect(trace50.parsed.rollCount).toBe(24);
    expect(trace50.parsed.metersPerRoll).toBe(50);
    expect(trace50.savedFabric?.standardRollMeters).toBe(50);
    expect(trace50.whatsappConfirmationCard.body).toContain('24 rolls × 50m = 1,200m');
    const rolls50 = db.listRolls(trace50.savedFabric!.id);
    expect(rolls50).toHaveLength(24);
    expect(rolls50.reduce((s, r) => s + r.availableMeters, 0)).toBe(1200);

    const trace30 = await ingestWhatsAppCatalogMessage('Linen Cream Curtain, 150metres, 5 rolls, 1450/m', {
      repo: db,
      simulateFault: 'malformed_json',
      forcePublish: true,
    });
    expect(trace30.parsed.rollCount).toBe(5);
    expect(trace30.parsed.metersPerRoll).toBe(30);
    expect(trace30.savedFabric?.standardRollMeters).toBe(30);
    expect(trace30.whatsappConfirmationCard.body).toContain('5 rolls × 30m = 150m');
    const rolls30 = db.listRolls(trace30.savedFabric!.id);
    expect(rolls30).toHaveLength(5);
    expect(rolls30.reduce((s, r) => s + r.availableMeters, 0)).toBe(150);

    // Restocking the 50m-roll curtain via buttons adds 3 × 50m = +150m (NOT 90m!)
    const sku50 = trace50.savedFabric!.sku;
    const pick50 = await send(sku50, { interactiveReplyId: `inv_pick:${sku50}` });
    expect(pick50.replyText).toContain('24 rolls × 50m');
    expect(pick50.replyText).toContain('Std 50m/roll');

    const qty50 = await send('3 rolls', { interactiveReplyId: `inv_qty:${sku50}:3` });
    expect(qty50.replyText).toContain('+3 rolls × 50m = *+150m*');

    const confirmed = await send('Confirm & Save', { interactiveReplyId: 'inv_confirm_rolls' });
    expect(confirmed.replyText).toContain('1350.0m in stock');
    expect(confirmed.replyText).toContain('27 rolls × 50m');

    // parseAddRollsDetails respects each curtain's real roll size
    const parsedFor50 = parseAddRollsDetails('add 150m to FAB', 50);
    expect(parsedFor50.rollCount).toBe(3);
    expect(parsedFor50.metersPerRoll).toBe(50);

    const parsedFor30 = parseAddRollsDetails('add 150m to FAB', 30);
    expect(parsedFor30.rollCount).toBe(5);
    expect(parsedFor30.metersPerRoll).toBe(30);

    const parsedBoth = parseAddRollsDetails('24 rolls 1200m');
    expect(parsedBoth.rollCount).toBe(24);
    expect(parsedBoth.metersPerRoll).toBe(50);

    // Mixed roll lengths display honestly instead of multiplying by one length
    const mixedRolls = [
      { initialMeters: 30 },
      { initialMeters: 30 },
      { initialMeters: 12 },
    ];
    expect(getFabricStandardRollMeters({ standardRollMeters: undefined }, mixedRolls)).toBe(30);
    expect(formatRollBreakdown(mixedRolls, 30)).toBe('3 rolls · std 30m/roll');
  });

  it('supports flexible Edit Details menus, roll-size switching, dye lot editing, inline typed edits, and stale edit guards', async () => {
    const fab = db.listFabrics(true).find((f) => f.sku === 'TRK-312') ?? db.listFabrics(true)[0];
    const beforeRolls = db.listRolls(fab.id).length;

    // 1. Add Rolls: pick curtain -> switch roll size to 50m -> pick 5 rolls -> verifies +250m
    const pick = await send(fab.sku, { interactiveReplyId: `inv_pick:${fab.sku}` });
    expect(pick.interactive?.kind).toBe('list');
    if (pick.interactive?.kind === 'list') {
      const meta = buildMetaInteractiveObject(pick.replyText, pick.interactive);
      expect(meta.type).toBe('list');
    }

    const lenSwitched = await send('Use 50m rolls', { interactiveReplyId: `inv_pick_len:${fab.sku}:50` });
    expect(lenSwitched.replyText).toContain('50m/roll');
    expect(lenSwitched.interactive?.kind).toBe('list');

    const confirm1 = await send('5 rolls', { interactiveReplyId: `inv_qty:${fab.sku}:5` });
    expect(confirm1.replyText).toContain('+5 rolls × 50m = *+250m*');
    expect(confirm1.interactive?.kind).toBe('buttons');

    // 2. Open Edit Details multi-section list (3 sections, 10 rows total, Meta-compliant)
    const editMenu = await send('Edit Details', { interactiveReplyId: 'inv_edit_menu' });
    expect(editMenu.awaitingFollowUp).toBe(true);
    expect(editMenu.interactive?.kind).toBe('list');
    if (editMenu.interactive?.kind === 'list') {
      const sections = editMenu.interactive.sections ?? [];
      expect(sections.map((s) => s.title)).toEqual(['Roll Count', 'Meters per Roll', 'Other']);
      expect(sections.reduce((sum, s) => sum + s.rows.length, 0)).toBe(10);
      const built = buildMetaInteractiveObject(editMenu.replyText, editMenu.interactive);
      expect(built.type).toBe('list');
    }

    // 3. Adjust roll count, roll length, and dye lot via buttons + reply
    const setRolls = await send('10 rolls', { interactiveReplyId: 'inv_set_rolls:10' });
    expect(setRolls.replyText).toContain('+10 rolls × 50m = *+500m*');

    const setLen = await send('40m / roll', { interactiveReplyId: 'inv_set_len:40' });
    expect(setLen.replyText).toContain('+10 rolls × 40m = *+400m*');

    const lotPrompt = await send('Set Dye Lot', { interactiveReplyId: 'inv_set_lot' });
    expect(lotPrompt.awaitingFollowUp).toBe(true);
    const lotSet = await send('LOT-26Z');
    expect(lotSet.replyText).toContain('LOT-26Z');
    expect(lotSet.replyText).toContain('+10 rolls × 40m = *+400m*');

    // 4. Inline typed edits directly on the confirmation card
    const inlineRolls = await send('12');
    expect(inlineRolls.replyText).toContain('+12 rolls × 40m = *+480m*');

    const inlineLen = await send('50m');
    expect(inlineLen.replyText).toContain('+12 rolls × 50m = *+600m*');

    const inlineLot = await send('lot 99A');
    expect(inlineLot.replyText).toContain('99A');
    expect(inlineLot.replyText).toContain('+12 rolls × 50m = *+600m*');

    // 5. Confirm & Save writes exact edited count, length, and dye lot
    const saved = await send('Confirm & Save', { interactiveReplyId: 'inv_confirm_rolls' });
    expect(saved.awaitingFollowUp).toBe(false);
    const afterRolls = db.listRolls(fab.id);
    expect(afterRolls.length).toBe(beforeRolls + 12);
    const newlyAdded = afterRolls.slice(beforeRolls);
    expect(newlyAdded.every((r) => r.initialMeters === 50 && r.dyeLot === '99A')).toBe(true);

    // 6. Record Sale flexible Edit Details menu + inline typed edit
    const saleFab = db.listFabrics(true).find((f) => f.totalUnreservedMeters >= 20) ?? fab;
    const beforeFree = saleFab.totalUnreservedMeters;

    const salePick = await send(saleFab.sku, { interactiveReplyId: `sale_pick:${saleFab.sku}` });
    expect(salePick.interactive?.kind).toBe('list');
    const saleConfirm1 = await send('6m', { interactiveReplyId: `sale_qty:${saleFab.sku}:6` });
    expect(saleConfirm1.interactive?.kind).toBe('buttons');

    const saleEdit = await send('Edit Details', { interactiveReplyId: 'sale_edit_menu' });
    expect(saleEdit.interactive?.kind).toBe('list');
    if (saleEdit.interactive?.kind === 'list') {
      const built = buildMetaInteractiveObject(saleEdit.replyText, saleEdit.interactive);
      expect(built.type).toBe('list');
      expect((saleEdit.interactive.sections ?? []).map((s) => s.title)).toEqual([
        'Meters Sold',
        'Payment Method',
        'Other',
      ]);
    }

    const saleM = await send('12m', { interactiveReplyId: 'sale_set_m:12' });
    expect(saleM.replyText).toContain('12m');
    const salePay = await send('M-Pesa', { interactiveReplyId: 'sale_set_pay:mpesa' });
    expect(salePay.replyText).toMatch(/m-?pesa/i);

    const saleInline = await send('8.5m cash');
    expect(saleInline.replyText).toContain('8.5m');
    expect(saleInline.replyText).toMatch(/cash/i);

    const saleDone = await send('Confirm Deduction', { interactiveReplyId: 'sale_confirm' });
    expect(saleDone.awaitingFollowUp).toBe(false);
    const afterSaleFab = db.listFabrics(true).find((f) => f.id === saleFab.id)!;
    expect(Number((beforeFree - afterSaleFab.totalUnreservedMeters).toFixed(1))).toBe(8.5);

    // 7. Tappable Custom Qty from Pick Rolls (works even after session clear) -> enter 7
    clearWhatsAppAdminSessions(db);
    const customFromList = await send('Custom Qty', { interactiveReplyId: `inv_custom_rolls:${fab.sku}` });
    expect(customFromList.awaitingFollowUp).toBe(true);
    expect(customFromList.replyText).toContain('1–50');
    const badCustom = await send('abc');
    expect(badCustom.awaitingFollowUp).toBe(true);
    expect(badCustom.replyText).toContain('1 to 50');
    const entered7 = await send('7');
    expect(entered7.replyText).toContain('+7 rolls ×');

    // 8. Tappable Custom Qty & Custom Size from Edit Details -> enter 6 and 35
    const editAgain = await send('Edit Details', { interactiveReplyId: 'inv_edit_menu' });
    if (editAgain.interactive?.kind === 'list') {
      const ids = (editAgain.interactive.sections ?? []).flatMap((s) => s.rows.map((r) => r.id));
      expect(ids).toContain('inv_custom_rolls');
      expect(ids).toContain('inv_custom_len');
    }
    const customQtyPrompt = await send('Custom Qty', { interactiveReplyId: 'inv_custom_rolls' });
    expect(customQtyPrompt.awaitingFollowUp).toBe(true);
    const entered6 = await send('6');
    expect(entered6.replyText).toContain('+6 rolls ×');

    const customLenPrompt = await send('Custom Size', { interactiveReplyId: 'inv_custom_len' });
    expect(customLenPrompt.awaitingFollowUp).toBe(true);
    const entered35 = await send('35');
    expect(entered35.replyText).toContain('+6 rolls × 35m = *+210m*');

    // 9. Stale session-only edit buttons return clean expiry message
    for (const staleId of ['inv_edit_menu', 'inv_custom_rolls', 'inv_custom_len', 'inv_set_len:50', 'sale_set_pay:mpesa']) {
      clearWhatsAppAdminSessions(db);
      const stale = await send('stale action', { interactiveReplyId: staleId });
      expect(stale.commandType).toBe('HELP');
      expect(stale.awaitingFollowUp).toBe(false);
      expect(stale.replyText).toContain('expired');
    }
  });

  it('groups Check Stock detail cards by dye lot so every roll and meter adds up visibly', async () => {
    const lin = db.getFabricBySku('LIN-140')!;
    const added = db.addRollsToFabric(lin.id, 13, 45, 'LOT-26L3');
    expect(added.ok).toBe(true);

    const card = await send('Check Stock', { interactiveReplyId: 'stock_pick:LIN-140' });
    expect(card.commandType).toBe('STOCK_CHECK');
    expect(card.replyText).toContain('By Dye Lot:');
    expect(card.replyText).toContain('LOT-14A');
    expect(card.replyText).toContain('LOT-26L3');
    expect(card.replyText).toContain('13 full rolls × 45m');
    expect(card.replyText).toContain('585.0m');
    expect(card.replyText).toContain('36.5m + 585.0m = 621.5m');
    // Footer restock hint matches R01's actual original roll length (35m), not 45m or 30m
    expect(card.replyText).toContain('restock LIN-140-R01 35m');
  });
});
