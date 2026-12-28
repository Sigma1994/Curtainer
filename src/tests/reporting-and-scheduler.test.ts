import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../lib/db/repository.ts';
import {
  buildExecutiveDailySummary,
  checkAndRunScheduledDailySummaryAsync,
} from '../lib/daily-summary.ts';
import { buildComprehensiveAnalyticsBundle } from '../lib/reporting/analytics-engine.ts';
import { buildExecutiveDailyReportPdfDoc } from '../lib/reporting/daily-report-pdf.ts';
import {
  clearWhatsAppAdminSessions,
  handleWhatsAppAdminMessage,
} from '../lib/ai/whatsapp-admin-router.ts';
import { buildMetaInteractiveObject } from '../lib/integrations/whatsapp-client.ts';

const OWNER_PHONE = '0722884100';

function send(text: string, interactiveReplyId?: string) {
  return handleWhatsAppAdminMessage({
    senderPhone: OWNER_PHONE,
    text,
    interactiveReplyId,
    intentLlmOverride: async () => {
      throw new Error('offline_test');
    },
  });
}

describe('Comprehensive Reporting, Colorful On-Demand PDF, Fixed 8 PM Broadcast & Interactive Controls', () => {
  const origToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const origPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const origTemplate = process.env.WHATSAPP_DAILY_REPORT_TEMPLATE;

  beforeEach(() => {
    db.reset(new Date('2026-12-26T10:00:00+03:00'));
    clearWhatsAppAdminSessions(db);
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    delete process.env.WHATSAPP_DAILY_REPORT_TEMPLATE;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (origToken === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
    else process.env.WHATSAPP_ACCESS_TOKEN = origToken;
    if (origPhoneId === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    else process.env.WHATSAPP_PHONE_NUMBER_ID = origPhoneId;
    if (origTemplate === undefined) delete process.env.WHATSAPP_DAILY_REPORT_TEMPLATE;
    else process.env.WHATSAPP_DAILY_REPORT_TEMPLATE = origTemplate;
  });

  it('builds 5 core reports scored on CLARITY, PRECISION, and ACCURACY with exactly 3 recommendations each and strict delivery modes', () => {
    const bundle = buildComprehensiveAnalyticsBundle(db);
    expect(bundle.deliveryPolicy.dailyTextSummary).toBe('automated_scheduled');
    expect(bundle.deliveryPolicy.dailyPdfReport).toBe('on_demand_only');
    expect(bundle.deliveryPolicy.fullReport).toBe('on_demand_only');

    expect(bundle.overallQuality.clarity.score).toBeGreaterThanOrEqual(0);
    expect(bundle.overallQuality.clarity.score).toBeLessThanOrEqual(100);
    expect(bundle.overallQuality.precision.score).toBeGreaterThanOrEqual(0);
    expect(bundle.overallQuality.accuracy.score).toBeGreaterThanOrEqual(0);
    expect(bundle.overallRecommendations).toHaveLength(3);

    expect(bundle.reports).toHaveLength(5);
    for (const rep of bundle.reports) {
      expect(rep.quality.clarity.score).toBeGreaterThanOrEqual(0);
      expect(rep.quality.precision.score).toBeGreaterThanOrEqual(0);
      expect(rep.quality.accuracy.score).toBeGreaterThanOrEqual(0);
      expect(rep.recommendations).toHaveLength(3);
      for (const rec of rep.recommendations) {
        expect(rec.title.length).toBeGreaterThan(5);
        expect(rec.actionStep.length).toBeGreaterThan(10);
        expect(rec.expectedImpact.length).toBeGreaterThan(10);
      }
    }

    const summary = buildExecutiveDailySummary(db);
    expect(summary.whatsappFormattedText).toContain('*3 Main Recommendations*');
    expect(summary.whatsappFormattedText).toContain('1. ');
    expect(summary.whatsappFormattedText).toContain('2. ');
    expect(summary.whatsappFormattedText).toContain('3. ');
  });

  it('generates a valid multi-page on-demand colorful PDF with vector charts', () => {
    const bundle = buildComprehensiveAnalyticsBundle(db);
    const doc = buildExecutiveDailyReportPdfDoc(bundle);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(3);
    const bytes = new Uint8Array(doc.output('arraybuffer'));
    const header = new TextDecoder().decode(bytes.slice(0, 5));
    expect(header).toBe('%PDF-');
    expect(bytes.byteLength).toBeGreaterThan(5000);
  });

  it('delivers the automated 8:00 PM broadcast live via Meta API, retries after failure, falls back on 24h window error, and respects pause/off states', async () => {
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-meta-token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '123456789';
    process.env.WHATSAPP_DAILY_REPORT_TEMPLATE = 'daily_owner_pulse_en';

    db.updateDailySummaryConfig({ autoSendEnabled: true, sendHourEat: 20, sendMinuteEat: 0, recipientPhones: ['254722884100'] });

    // Before 20:00 EAT (16:45 UTC = 19:45 EAT) -> skipped
    const early = await checkAndRunScheduledDailySummaryAsync(db, new Date('2026-12-26T16:45:00Z'));
    expect(early.skippedReason).toBe('before_scheduled_time');

    // First attempt fails (not 24h error) -> MUST NOT mark lastAutoSentDateEat!
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Temporary Meta error', code: 500 } }), { status: 500 })
    );
    const failedRun = await checkAndRunScheduledDailySummaryAsync(db, new Date('2026-12-26T17:01:00Z'));
    expect(failedRun.record?.deliveryStatus).toBe('failed');
    expect(db.getDailySummaryConfig().lastAutoSentDateEat).toBeUndefined();
    expect(db.getDailySummaryConfig().lastDeliveryStatus).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Retry backoff blocks immediate retry 1 min later
    const backoff = await checkAndRunScheduledDailySummaryAsync(db, new Date('2026-12-26T17:02:00Z'));
    expect(backoff.skippedReason).toBe('retry_backoff');

    // After 10 min backoff, Meta returns 24h window error (131047) -> automatically falls back to approved template!
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'Re-engagement message required', code: 131047 } }), { status: 400 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ messages: [{ id: 'wamid.template-ok' }] }), { status: 200 })
      );

    const recovered = await checkAndRunScheduledDailySummaryAsync(db, new Date('2026-12-26T17:15:00Z'));
    expect(recovered.record?.deliveryStatus).toBe('ok');
    expect(recovered.deliveries?.[0]?.externalMessageId).toBe('wamid.template-ok');
    expect(db.getDailySummaryConfig().lastAutoSentDateEat).toBe('2026-12-26');

    // First call of recovered sent interactive controls
    const firstPayload = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(firstPayload.type).toBe('interactive');
    // Fallback call sent configured template
    const fallbackPayload = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
    expect(fallbackPayload.type).toBe('template');
    expect(fallbackPayload.template.name).toBe('daily_owner_pulse_en');

    // Same EAT day -> skipped
    const dup = await checkAndRunScheduledDailySummaryAsync(db, new Date('2026-12-26T18:00:00Z'));
    expect(dup.skippedReason).toBe('already_sent_today');

    // Pause until Dec 29 -> skipped on Dec 27, auto-resumes on Dec 30!
    db.updateDailySummaryConfig({ pausedUntilIso: '2026-12-29T18:00:00Z' });
    const paused = await checkAndRunScheduledDailySummaryAsync(db, new Date('2026-12-27T17:10:00Z'));
    expect(paused.skippedReason).toBe('report_paused_until');

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ messages: [{ id: 'wamid.resumed' }] }), { status: 200 })
    );
    const afterPause = await checkAndRunScheduledDailySummaryAsync(db, new Date('2026-12-30T17:10:00Z'));
    expect(afterPause.record?.deliveryStatus).toBe('ok');
    expect(db.getDailySummaryConfig().pausedUntilIso).toBeNull();
  });

  it('supports interactive WhatsApp controls to change time, pause for durations, turn off indefinitely, and resume via START/RESUME/prompt', async () => {
    const pulse = await send("Today's Pulse", 'menu_pulse');
    expect(pulse.replyText).toContain('*3 Main Recommendations*');
    expect(pulse.interactive?.kind).toBe('buttons');
    if (pulse.interactive?.kind === 'buttons') {
      expect(pulse.interactive.buttons.map((b) => b.id)).toEqual([
        'rep_change_time',
        'rep_pause_menu',
        'rep_turn_off',
      ]);
      const built = buildMetaInteractiveObject(pulse.replyText, pulse.interactive);
      expect(built.type).toBe('button');
    }

    // Change Time via list
    const timeMenu = await send('Change Time', 'rep_change_time');
    expect(timeMenu.interactive?.kind).toBe('list');
    if (timeMenu.interactive?.kind === 'list') {
      expect(buildMetaInteractiveObject(timeMenu.replyText, timeMenu.interactive).type).toBe('list');
    }
    const timeSet = await send('9:00 PM', 'rep_set_time:21:00');
    expect(db.getDailySummaryConfig().sendHourEat).toBe(21);
    expect(timeSet.replyText).toContain('21:00');

    // Custom Time
    const customPrompt = await send('Custom Time', 'rep_custom_time');
    expect(customPrompt.awaitingFollowUp).toBe(true);
    const customDone = await send('7:30pm');
    expect(db.getDailySummaryConfig().sendHourEat).toBe(19);
    expect(db.getDailySummaryConfig().sendMinuteEat).toBe(30);
    expect(customDone.replyText).toContain('19:30');

    // Pause for 3 days -> sends clear resume keyword instructions
    const pauseMenu = await send('Pause Report', 'rep_pause_menu');
    expect(pauseMenu.interactive?.kind).toBe('list');
    const paused3d = await send('Pause 3 days', 'rep_pause:3d');
    expect(db.getDailySummaryConfig().pausedUntilIso).toBeTruthy();
    expect(paused3d.replyText).toContain('START');
    expect(paused3d.replyText).toContain('RESUME');

    // Resume via START while paused
    const resumedStart = await send('START');
    expect(resumedStart.commandType).toBe('REPORT_SCHEDULE');
    expect(db.getDailySummaryConfig().pausedUntilIso).toBeNull();
    expect(db.getDailySummaryConfig().autoSendEnabled).toBe(true);

    // Custom pause duration -> 5 days
    await send('Custom Duration', 'rep_pause_custom');
    const paused5d = await send('5 days');
    expect(paused5d.replyText).toContain('5 days');
    expect(paused5d.replyText).toContain('RESUME');

    // Resume via natural AI prompt
    const resumedPrompt = await send('turn daily 8:00 PM reports back on');
    expect(resumedPrompt.commandType).toBe('REPORT_SCHEDULE');
    expect(db.getDailySummaryConfig().pausedUntilIso).toBeNull();

    // Turn Off indefinitely -> sends clear resume instructions
    const offRes = await send('Turn Off', 'rep_turn_off');
    expect(db.getDailySummaryConfig().pausedIndefinitely).toBe(true);
    expect(db.getDailySummaryConfig().autoSendEnabled).toBe(false);
    expect(offRes.replyText).toContain('START');
    expect(offRes.replyText).toContain('RESUME');
    expect(offRes.replyText).toContain('reports back on');

    // Resume via RESUME keyword
    const resumed = await send('RESUME');
    expect(resumed.commandType).toBe('REPORT_SCHEDULE');
    expect(db.getDailySummaryConfig().pausedIndefinitely).toBe(false);
    expect(db.getDailySummaryConfig().autoSendEnabled).toBe(true);

    // Natural typed pause & time change commands
    await send('pause daily report for 1 week');
    expect(db.getDailySummaryConfig().pausedUntilIso).toBeTruthy();
    await send('change report time to 20:00');
    expect(db.getDailySummaryConfig().sendHourEat).toBe(20);
    expect(db.getDailySummaryConfig().sendMinuteEat).toBe(0);
    expect(db.getDailySummaryConfig().pausedUntilIso).toBeNull();
  });
});
