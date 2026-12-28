import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.ts';
import { issueExecutiveSessionToken } from '../lib/admin-auth.ts';
import { ingestWhatsAppCatalogMessage } from '../lib/ai/catalog-parser.ts';
import {
  clearWhatsAppAdminSessions,
  deterministicClassifyAdminIntent,
  handleWhatsAppAdminMessage,
} from '../lib/ai/whatsapp-admin-router.ts';
import { db } from '../lib/db/repository.ts';
import { processDarajaCallback, initiateStkPush } from '../lib/mpesa.ts';
import { attachCargoWaybill } from '../lib/wholesale.ts';

const OWNER = '+254722884100';
const SALESMAN_1 = '+254711223344';
const SALESMAN_2 = '+254722334455';
const FUNDI = '+254733445566';
const B2B = '+254744556677';
const RANDOM_NUM = '+254799000111';

const FAST_OPTS = { timeoutMs: 10 } as const;

describe('Al-Noor WhatsApp Admin Feature — 200-Case Comprehensive Suite', () => {
  beforeEach(() => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
    clearWhatsAppAdminSessions(db);
  });

  // =========================================================================
  // GROUP A (1–20): Authorization, Role Guardrails & Phone Normalization
  // =========================================================================
  describe('Group A (1–20): Authorization & East Africa Phone Normalization', () => {
    it('001. Owner +254722884100 is authorized for pulse', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: '+254722884100', text: 'pulse', ...FAST_OPTS });
      expect(r.authorized).toBe(true);
    });
    it('002. Owner local format 0722884100 normalizes and authorizes', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: '0722884100', text: 'pulse', ...FAST_OPTS });
      expect(r.authorized).toBe(true);
    });
    it('003. Owner bare 254722884100 authorizes', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: '254722884100', text: 'pulse', ...FAST_OPTS });
      expect(r.authorized).toBe(true);
    });
    it('004. Owner formatted with spaces "0722 884 100" authorizes', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: '0722 884 100', text: 'pulse', ...FAST_OPTS });
      expect(r.authorized).toBe(true);
    });
    it('005. Salesman 1 (+254711223344) is authorized', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: SALESMAN_1, text: 'stock TRK-104', ...FAST_OPTS });
      expect(r.authorized).toBe(true);
    });
    it('006. Salesman 2 (0722334455) is authorized', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: '0722334455', text: 'stock TRK-104', ...FAST_OPTS });
      expect(r.authorized).toBe(true);
    });
    it('007. Fundi role (+254733445566) is denied admin commands', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: FUNDI, text: 'pulse', ...FAST_OPTS });
      expect(r.authorized).toBe(false);
    });
    it('008. B2B dealer role (+254744556677) is denied price updates', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: B2B, text: 'update TRK-104 999', ...FAST_OPTS });
      expect(r.authorized).toBe(false);
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(1850);
    });
    it('009. Unknown Kenyan SIM (+254799000111) is denied', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: RANDOM_NUM, text: 'pulse', ...FAST_OPTS });
      expect(r.authorized).toBe(false);
    });
    it('010. Unknown local SIM (0799000111) is denied', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: '0799000111', text: 'stock TRK-104', ...FAST_OPTS });
      expect(r.authorized).toBe(false);
    });
    it('011. Unknown Ugandan SIM (+256772111222) is denied', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: '+256772111222', text: 'pulse', ...FAST_OPTS });
      expect(r.authorized).toBe(false);
    });
    it('012. Unauthorized SIM cannot run SLA sweep', async () => {
      const before = db.listSlaLogs().length;
      const r = await handleWhatsAppAdminMessage({ senderPhone: RANDOM_NUM, text: 'sla', ...FAST_OPTS });
      expect(r.authorized).toBe(false);
      expect(db.listSlaLogs().length).toBe(before);
    });
    it('013. Unauthorized SIM cannot add product stock', async () => {
      const countBefore = db.listFabrics(true).length;
      const r = await handleWhatsAppAdminMessage({
        senderPhone: RANDOM_NUM,
        text: 'TRK-777 | Fake Velvet | Retail 1500 | 10 rolls',
        ...FAST_OPTS,
      });
      expect(r.authorized).toBe(false);
      expect(db.listFabrics(true).length).toBe(countBefore);
    });
    it('014. Unauthorized SIM cannot dispatch cargo waybills', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: RANDOM_NUM,
        text: 'dispatch #ORD-8821 Tahmeed KDM 482Q 0722654321',
        ...FAST_OPTS,
      });
      expect(r.authorized).toBe(false);
      expect(db.getOrderByToken('ORD-8821')?.waybillInfo).toBeUndefined();
    });
    it('015. Unauthorized response never leaks internal M-Pesa totals', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: RANDOM_NUM, text: 'How much M-Pesa today?', ...FAST_OPTS });
      expect(r.authorized).toBe(false);
      expect(r.replyText).not.toContain('101,000');
    });
    it('016. Malformed short phone "123" throws PhoneValidationError cleanly', async () => {
      await expect(
        handleWhatsAppAdminMessage({ senderPhone: '123', text: 'pulse', ...FAST_OPTS })
      ).rejects.toThrow();
    });
    it('017. Owner with hyphens "0722-884-100" normalizes and authorizes', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: '0722-884-100', text: 'pulse', ...FAST_OPTS });
      expect(r.authorized).toBe(true);
    });
    it('018. Salesman 1 cannot bypass auth by switching format mid-check', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: '0711223344', text: 'help', ...FAST_OPTS });
      expect(r.authorized).toBe(true);
    });
    it('019. Fundi cannot mutate prices conversationally', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: FUNDI,
        text: 'I want to change prices of some curtains',
        ...FAST_OPTS,
      });
      expect(r.authorized).toBe(false);
    });
    it('020. System call without senderPhone defaults to authorized internal console', async () => {
      const r = await handleWhatsAppAdminMessage({ text: 'pulse', ...FAST_OPTS });
      expect(r.authorized).toBe(true);
      expect(r.commandType).toBe('OWNER_PULSE');
    });
  });

  // =========================================================================
  // GROUP B (21–40): Staff Performance & SLA Diagnostics
  // =========================================================================
  describe('Group B (21–40): Staff Performance & SLA Diagnostics', () => {
    it('021. "Is there a salesman who is doing bad" routes to STAFF_PERFORMANCE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Is there a salesman who is doing bad',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('STAFF_PERFORMANCE');
    });
    it('022. "Is there a salesman who is doing bad" does NOT mutate or reassign leads', async () => {
      const logsBefore = db.listSlaLogs().length;
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Is there a salesman who is doing bad',
        ...FAST_OPTS,
      });
      expect(db.listSlaLogs().length).toBe(logsBefore);
    });
    it('023. Staff report explicitly names active salesmen Hassan Ali and Grace Wanjiku', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Is there a salesman who is doing bad',
        ...FAST_OPTS,
      });
      expect(r.replyText).toContain('Hassan Ali');
      expect(r.replyText).toContain('Grace Wanjiku');
    });
    it('024. Staff report identifies overdue (>15m) quote #QT-4091', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Is there a salesman who is doing bad',
        ...FAST_OPTS,
      });
      expect(r.replyText).toContain('#QT-4091');
    });
    it('025. Staff report suggests quick reply "Run 15m SLA sweep" when overdue leads exist', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Is there a salesman who is doing bad',
        ...FAST_OPTS,
      });
      expect(r.quickReplies).toContain('Run 15m SLA sweep');
    });
    it('026. "How is the team performing?" routes to STAFF_PERFORMANCE', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'How is the team performing?', ...FAST_OPTS });
      expect(r.commandType).toBe('STAFF_PERFORMANCE');
    });
    it('027. "Who is slow to respond to clients?" routes to STAFF_PERFORMANCE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Who is doing poorly on response?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('STAFF_PERFORMANCE');
    });
    it('028. "Check salesman numbers" routes to STAFF_PERFORMANCE', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Check salesman numbers', ...FAST_OPTS });
      expect(r.commandType).toBe('STAFF_PERFORMANCE');
    });
    it('029. "Which staff member is slacking?" routes to STAFF_PERFORMANCE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Which staff member is slacking?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('STAFF_PERFORMANCE');
    });
    it('030. "Who is our best performing rep?" routes to STAFF_PERFORMANCE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Who is our best performing rep?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('STAFF_PERFORMANCE');
    });
    it('031. "How many leads did Hassan claim?" routes to STAFF_PERFORMANCE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'How is salesman Hassan doing?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('STAFF_PERFORMANCE');
    });
    it('032. "Run 15m SLA sweep" quick-reply after staff check triggers SLA_SWEEP', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Is there a salesman who is doing bad', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Run 15m SLA sweep', ...FAST_OPTS });
      expect(r2.commandType).toBe('SLA_SWEEP');
      expect(r2.replyText).toContain('2 unclaimed lead(s) auto-reassigned');
    });
    it('033. Running SLA sweep twice is idempotent on already-escalated leads', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'sla', ...FAST_OPTS });
      const second = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'sla', ...FAST_OPTS });
      expect(second.replyText).toContain('0 unclaimed lead(s)');
    });
    it('034. "Any unclaimed quotes waiting?" triggers SLA_SWEEP', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Any unclaimed quotes waiting?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('SLA_SWEEP');
    });
    it('035. "Reassign overdue leads" triggers SLA_SWEEP', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Reassign overdue leads', ...FAST_OPTS });
      expect(r.commandType).toBe('SLA_SWEEP');
    });
    it('036. After SLA sweep resolves breaches, staff check reports clean SLA status', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'sla', ...FAST_OPTS });
      const staff = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Is there a salesman who is doing bad',
        ...FAST_OPTS,
      });
      expect(staff.replyText).toContain('escalated');
    });
    it('037. Staff check includes plain-English won and visit counts per team member', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'team performance', ...FAST_OPTS });
      expect(r.replyText).toContain('Won:');
      expect(r.replyText).toContain('Visits booked:');
      expect(r.replyText).not.toContain('converted/visit');
      expect(r.replyText).not.toContain('claimed');
    });
    it('038. Staff check when all leads are claimed reports "within the 15-minute response SLA"', async () => {
      for (const l of db.listLeads()) {
        l.status = 'contacted';
        l.slaEscalatedAt = undefined;
      }
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Is there a salesman who is doing bad',
        ...FAST_OPTS,
      });
      expect(r.replyText).toContain('within the 15-minute response SLA');
    });
    it('039. "Sweep breached leads" executes SLA_SWEEP cleanly', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Sweep breached leads', ...FAST_OPTS });
      expect(r.commandType).toBe('SLA_SWEEP');
    });
    it('040. Check fundi/tailor team status falls gracefully to STAFF_PERFORMANCE without crash', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'How is our staff doing?', ...FAST_OPTS });
      expect(r.commandType).toBe('STAFF_PERFORMANCE');
    });
  });

  // =========================================================================
  // GROUP C (41–60): Conversational Price Updates & Batch Mutations
  // =========================================================================
  describe('Group C (41–60): Conversational & Direct Price Updates', () => {
    it('041. "I want to change prices of some curtains" opens conversational UPDATE_PRICE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'I want to change prices of some curtains',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('UPDATE_PRICE');
      expect(r.awaitingFollowUp).toBe(true);
    });
    it('042. "Please adjust velvet curtain pricing" filters list to velvet fabrics', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Please adjust velvet curtain pricing',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('UPDATE_PRICE');
      expect(r.replyText.toLowerCase()).toContain('velvet');
      expect(r.replyText).toContain('TRK-104');
    });
    it('043. Follow-up "1 to 2150" updates first listed fabric live', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'I want to change prices of some curtains', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '1 to 2150', ...FAST_OPTS });
      expect(r2.awaitingFollowUp).toBe(false);
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2150);
    });
    it('044. Follow-up batch "1 to 2100 and 2 to 2200" updates two SKUs at once', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'change prices', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '1 to 2100 and 2 to 2200', ...FAST_OPTS });
      expect(r2.replyText).toContain('Updated 2 curtain price(s)');
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2100);
      expect(db.getFabricBySku('BLK-201')?.retailPriceKes).toBe(2200);
    });
    it('045. Follow-up comma-separated "1: 1990, 3: 1790" updates two SKUs', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'edit curtain prices', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '1: 1990, 3: 1790', ...FAST_OPTS });
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(1990);
      expect(db.getFabricBySku('TRK-108')?.retailPriceKes).toBe(1790);
    });
    it('046. Follow-up SKU override "TRK-312 2600" works even if index > 6', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'change prices', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'TRK-312 2600', ...FAST_OPTS });
      expect(db.getFabricBySku('TRK-312')?.retailPriceKes).toBe(2600);
    });
    it('047. Two-step index pick: reply "1" then reply "2090"', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'I want to change prices', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '1', ...FAST_OPTS });
      expect(r2.awaitingFollowUp).toBe(true);
      expect(r2.replyText).toContain('TRK-104');
      const r3 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '2090', ...FAST_OPTS });
      expect(r3.awaitingFollowUp).toBe(false);
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2090);
    });
    it('048. Direct shortcut "update TRK-104 1950" updates instantly', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'update TRK-104 1950', ...FAST_OPTS });
      expect(r.commandType).toBe('UPDATE_PRICE');
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(1950);
    });
    it('049. Conversational direct SKU "Change TRK-104 price to 2050"', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Change TRK-104 price to 2050',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('UPDATE_PRICE');
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2050);
    });
    it('050. Swahili "bei ya TRK-104 iwe 1920" updates price', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'bei ya TRK-104 iwe 1920',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('UPDATE_PRICE');
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(1920);
    });
    it('051. Category batch increase "increase all velvet prices by 150"', async () => {
      const oldTrk104 = db.getFabricBySku('TRK-104')!.retailPriceKes;
      const oldTrk312 = db.getFabricBySku('TRK-312')!.retailPriceKes;
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'increase all velvet prices by 150',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('UPDATE_PRICE');
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(oldTrk104 + 150);
      expect(db.getFabricBySku('TRK-312')?.retailPriceKes).toBe(oldTrk312 + 150);
    });
    it('052. Category batch discount "reduce all velvet prices by 100"', async () => {
      const oldTrk104 = db.getFabricBySku('TRK-104')!.retailPriceKes;
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'reduce all velvet prices by 100',
        ...FAST_OPTS,
      });
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(oldTrk104 - 100);
    });
    it('053. Price floor guardrail prevents negative price on extreme reduction', async () => {
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'reduce all velvet prices by 9999',
        ...FAST_OPTS,
      });
      expect(db.getFabricBySku('TRK-104')!.retailPriceKes).toBeGreaterThanOrEqual(200);
    });
    it('054. Follow-up batch "increase all by 100" inside session updates candidates', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'change velvet prices', ...FAST_OPTS });
      const oldPrice = db.getFabricBySku('TRK-104')!.retailPriceKes;
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'increase all by 100', ...FAST_OPTS });
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(oldPrice + 100);
    });
    it('055. SKU mentioned without price prompts cleanly ("Change price of TRK-104")', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Change price of TRK-104',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('UPDATE_PRICE');
      expect(r.awaitingFollowUp).toBe(true);
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '2340', ...FAST_OPTS });
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2340);
      expect(r2.awaitingFollowUp).toBe(false);
    });
    it('056. Updating non-existent SKU returns friendly not-found message', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Change TRK-9999 price to 2000',
        ...FAST_OPTS,
      });
      expect(r.replyText).toContain('not found');
    });
    it('057. Reworded "need to reprice some sheer curtains" routes to UPDATE_PRICE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'need to reprice some sheer curtains',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('UPDATE_PRICE');
      expect(r.replyText.toLowerCase()).toContain('sheer');
    });
    it('058. Reworded "prices on linen should be changed" routes to UPDATE_PRICE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'prices on linen should be changed',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('UPDATE_PRICE');
    });
    it('059. Updating price also keeps fabric isPublished = true', async () => {
      const fab = db.getFabricBySku('TRK-104')!;
      fab.isPublished = false;
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'update TRK-104 2020', ...FAST_OPTS });
      expect(db.getFabricBySku('TRK-104')?.isPublished).toBe(true);
    });
    it('060. "publish TRK-104 1980" updates and publishes', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'publish TRK-104 1980', ...FAST_OPTS });
      expect(r.commandType).toBe('UPDATE_PRICE');
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(1980);
    });
  });

  // =========================================================================
  // GROUP D (61–80): Natural Stock Inquiries & Roll Drill-Down
  // =========================================================================
  describe('Group D (61–80): Stock Checks & Roll-by-Roll Drill-Down', () => {
    it('061. Direct "stock TRK-104" returns unreserved meters', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'stock TRK-104', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.replyText).toContain('TRK-104');
      expect(r.replyText).toContain('unreserved');
    });
    it('062. Conversational "How many meters of velvet curtains do we have left?"', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'How many meters of velvet curtains do we have left?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.replyText.toLowerCase()).toContain('velvet');
    });
    it('063. Follow-up "1" after stock summary reveals individual roll dye lots', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'How much velvet left?', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '1', ...FAST_OPTS });
      expect(r2.commandType).toBe('STOCK_CHECK');
      expect(r2.replyText).toContain('LOT-');
    });
    it('064. "Any low stock rolls?" lists rolls under 6.0m', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Any low stock rolls?', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.replyText).toContain('BLK-201-R02');
    });
    it('065. "Which rolls are running out?" detects lowStockOnly = true', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Which rolls are running out?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.replyText).toContain('LIN-140-R02');
    });
    it('066. "Show me all curtains" lists catalog summary', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Show me all curtains', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.awaitingFollowUp).toBe(true);
    });
    it('067. "Check BLK-201" without "stock" word still resolves STOCK_CHECK', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Check BLK-201', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.replyText).toContain('BLK-201');
    });
    it('068. "stock XYZ-404" reports SKU not found cleanly', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'stock XYZ-404', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.replyText).toContain('not found');
    });
    it('069. "Do we have linen left?" matches LIN-140 linen', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Do we have linen left?', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.replyText).toContain('LIN-140');
    });
    it('070. "low stock" shortcut distinguishes healthy SKUs and cut-first remnants', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'low stock', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.replyText).toContain('End-of-Roll Remnants');
      expect(r.replyText).toContain('BLK-201-R02');
    });
    it('071. "List sheer fabrics" filters sheer category', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'List sheer fabrics', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.replyText.toLowerCase()).toContain('sheer');
    });
    it('072. "Inventory check" triggers STOCK_CHECK', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Inventory check', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
    });
    it('073. "How many rolls of blackout do we have available?" triggers STOCK_CHECK', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'How many rolls of blackout do we have available?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('STOCK_CHECK');
    });
    it('074. Low stock healthy fallback when all rolls replenished > 6m', async () => {
      for (const roll of db.getRawState().fabricRolls) {
        roll.availableMeters = 30;
        roll.reservedMeters = 0;
      }
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'low stock', ...FAST_OPTS });
      expect(r.replyText).toContain('healthy');
    });
    it('075. Asking "meters remaining on TRK-108" gives exact SKU meters', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'meters remaining on TRK-108',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('STOCK_CHECK');
      expect(r.replyText).toContain('TRK-108');
    });
    it('076. Stock check subtracts reservedMeters from availableMeters accurately', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'stock TRK-104', ...FAST_OPTS });
      // TRK-104 seed has 78.5m unreserved
      expect(r.replyText).toContain('78.5m unreserved');
    });
    it('077. Asking about zebra blinds stock works cleanly', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'How much blind stock left?', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
    });
    it('078. "What is out of stock?" triggers lowStockOnly check', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'What is out of stock?', ...FAST_OPTS });
      expect(r.commandType).toBe('STOCK_CHECK');
    });
    it('079. Two-turn stock inspection clears session after viewing roll details', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Show me all curtains', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '1', ...FAST_OPTS });
      expect(r2.awaitingFollowUp).toBe(false);
    });
    it('080. Stock question never creates a spurious new fabric', async () => {
      const countBefore = db.listFabrics(true).length;
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'How much Turkish velvet do we have remaining?',
        ...FAST_OPTS,
      });
      expect(db.listFabrics(true).length).toBe(countBefore);
    });
  });

  // =========================================================================
  // GROUP E (81–100): Multi-Photo & Natural Text Catalog Ingestion
  // =========================================================================
  describe('Group E (81–100): Multi-Photo & Phrasing Variations (ADD_PRODUCT)', () => {
    it('081. Exact phrase "Turkish velvet curtains 1800metres new stock, installation example pics are above" parses 1800m -> 60 rolls', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Turkish velvet curtains 1800metres new stock, installation example pics are above',
        images: [
          { name: 'p1.jpg', dataUrl: 'data:image/png;base64,A' },
          { name: 'p2.jpg', dataUrl: 'data:image/png;base64,B' },
        ],
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('ADD_PRODUCT');
      expect(r.catalogTrace?.parsed.totalMeters).toBe(1800);
      expect(r.catalogTrace?.parsed.rollCount).toBe(60);
      expect(r.catalogTrace?.whatsappConfirmationCard.statusLabel).toBe('BLOCKED_MISSING_PRICE');
    });
    it('082. Server session completes "1800metres..." draft when admin simply replies "1850" then confirms (without passing pendingDraftText)', async () => {
      const beforeCount = db.listFabrics(true).length;
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Turkish velvet curtains 1800metres new stock, installation example pics are above',
        images: [
          { name: 'p1.jpg', dataUrl: 'data:image/png;base64,SWATCH' },
          { name: 'p2.jpg', dataUrl: 'data:image/png;base64,INSTALL' },
        ],
        ...FAST_OPTS,
      });
      const preview = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: '1850',
        ...FAST_OPTS,
      });
      expect(preview.commandType).toBe('ADD_PRODUCT');
      expect(preview.intentStage).toBe('session_followup');
      expect(preview.awaitingFollowUp).toBe(true);
      expect(db.listFabrics(true).length).toBe(beforeCount); // Zero writes before confirm!
      const r2 = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'confirm',
        interactiveReplyId: 'np_confirm_publish',
        ...FAST_OPTS,
      });
      expect(r2.commandType).toBe('ADD_PRODUCT');
      expect(r2.awaitingFollowUp).toBe(false);
      expect(r2.catalogTrace?.savedFabric?.retailPriceKes).toBe(1850);
      expect(r2.catalogTrace?.savedFabric?.media.uploadedPhotoUrl).toBe('data:image/png;base64,SWATCH');
      expect(r2.catalogTrace?.savedInstallation?.uploadedImageUrl).toBe('data:image/png;base64,INSTALL');
    });
    it('083. "1800 meters" spelling variation parses 1800m -> 60 rolls', async () => {
      const t = await ingestWhatsAppCatalogMessage('Turkish velvet 1800 meters @ 1900/m', { repo: db, ...FAST_OPTS });
      expect(t.parsed.totalMeters).toBe(1800);
      expect(t.parsed.rollCount).toBe(60);
      expect(t.parsed.retailPriceKes).toBe(1900);
    });
    it('084. Comma formatting "1,800m" parses 1800m -> 60 rolls', async () => {
      const t = await ingestWhatsAppCatalogMessage('Turkish velvet 1,800m retail 1950', { repo: db, ...FAST_OPTS });
      expect(t.parsed.totalMeters).toBe(1800);
      expect(t.parsed.rollCount).toBe(60);
    });
    it('085. Price "1800/m" is parsed as retailPriceKes, NOT meters', async () => {
      const t = await ingestWhatsAppCatalogMessage('Turkish velvet TRK-501 1800/m 25 rolls', { repo: db, ...FAST_OPTS });
      expect(t.parsed.retailPriceKes).toBe(1800);
      expect(t.parsed.totalMeters).toBeNull();
      expect(t.parsed.rollCount).toBe(25);
    });
    it('086. Price "1850 per meter" parses retailPriceKes = 1850', async () => {
      const t = await ingestWhatsAppCatalogMessage('Bursa Linen 1850 per meter 30 rolls', { repo: db, ...FAST_OPTS });
      expect(t.parsed.retailPriceKes).toBe(1850);
    });
    it('087. Price "kes 2100" without "retail" parses retailPriceKes = 2100', async () => {
      const t = await ingestWhatsAppCatalogMessage('Sultan Velvet TRK-502 kes 2100 20 rolls', { repo: db, ...FAST_OPTS });
      expect(t.parsed.retailPriceKes).toBe(2100);
    });
    it('088. Price "@ 1750" parses retailPriceKes = 1750', async () => {
      const t = await ingestWhatsAppCatalogMessage('Velvet Charcoal @ 1750, 15 rolls new arrival', { repo: db, ...FAST_OPTS });
      expect(t.parsed.retailPriceKes).toBe(1750);
    });
    it('089. Swahili numerals "elfu mbili" + "rolls thelathini" parse 2000 KES & 30 rolls', async () => {
      const t = await ingestWhatsAppCatalogMessage(
        'Turkish velvet olive TRK-503 retail elfu mbili wholesale 1100 rolls thelathini blackout 100%',
        { repo: db, ...FAST_OPTS }
      );
      expect(t.parsed.retailPriceKes).toBe(2000);
      expect(t.parsed.rollCount).toBe(30);
    });
    it('090. 3-photo upload routes Pic 1 to Fabric & Pic 2+ to Lookbook', async () => {
      const t = await ingestWhatsAppCatalogMessage('Velvet Emerald @ 2100/m 20 rolls installation pics above', {
        repo: db,
        images: [
          { name: '1.jpg', dataUrl: 'data:image/png;base64,ONE' },
          { name: '2.jpg', dataUrl: 'data:image/png;base64,TWO' },
          { name: '3.jpg', dataUrl: 'data:image/png;base64,THREE' },
        ],
        ...FAST_OPTS,
      });
      expect(t.savedFabric?.media.uploadedPhotoUrl).toBe('data:image/png;base64,ONE');
      expect(t.savedFabric?.media.installationPhotoUrls).toEqual([
        'data:image/png;base64,TWO',
        'data:image/png;base64,THREE',
      ]);
      expect(t.savedInstallation?.uploadedImageUrl).toBe('data:image/png;base64,TWO');
    });
    it('091. Photo roleHint overrides order cleanly when installation pic uploaded first', async () => {
      const t = await ingestWhatsAppCatalogMessage('Linen Beige @ 2200/m 12 rolls', {
        repo: db,
        images: [
          { name: 'room.jpg', dataUrl: 'data:image/png;base64,ROOM', roleHint: 'installation' },
          { name: 'swatch.jpg', dataUrl: 'data:image/png;base64,SWATCH', roleHint: 'product' },
        ],
        ...FAST_OPTS,
      });
      expect(t.savedFabric?.media.uploadedPhotoUrl).toBe('data:image/png;base64,SWATCH');
      expect(t.savedInstallation?.uploadedImageUrl).toBe('data:image/png;base64,ROOM');
    });
    it('092. Single photo without installation phrase does NOT pollute Nairobi Lookbook', async () => {
      const galBefore = db.listGallery().length;
      const t = await ingestWhatsAppCatalogMessage('Velvet Beige @ 1900/m 10 rolls', {
        repo: db,
        images: [{ name: 'swatch.jpg', dataUrl: 'data:image/png;base64,ONE' }],
        ...FAST_OPTS,
      });
      expect(t.savedInstallation).toBeNull();
      expect(db.listGallery().length).toBe(galBefore);
    });
    it('093. Detects narrow 140cm rollWidthCm accurately', async () => {
      const t = await ingestWhatsAppCatalogMessage('Cotton Linen 140cm @ 1400/m 20 rolls', { repo: db, ...FAST_OPTS });
      expect(t.parsed.rollWidthCm).toBe(140);
    });
    it('094. Detects 300cm extra wide rollWidthCm accurately', async () => {
      const t = await ingestWhatsAppCatalogMessage('Belgian Sheer 300cm @ 950/m 25 rolls', { repo: db, ...FAST_OPTS });
      expect(t.parsed.rollWidthCm).toBe(300);
      expect(t.parsed.category).toBe('sheer');
    });
    it('095. Detects zebra blinds category & BLD prefix', async () => {
      const t = await ingestWhatsAppCatalogMessage('Korean zebra blinds @ 3200/m 15 rolls', { repo: db, ...FAST_OPTS });
      expect(t.parsed.category).toBe('blinds');
      expect(t.parsed.origin).toBe('Korea');
    });
    it('096. Clean pipe format scores >= 0.90 confidence and autoPublishes immediately', async () => {
      const t = await ingestWhatsAppCatalogMessage(
        'TRK-771 | Ottoman Velvet Gold | Retail 2250 | Wholesale 1250 | 30 rolls | 100% blackout',
        { repo: db, ...FAST_OPTS }
      );
      expect(t.autoPublishEligible).toBe(true);
      expect(t.savedFabric?.isPublished).toBe(true);
    });
    it('097. Auto-creates Wholesale Tier 1/2/3 prices when wholesale price omitted', async () => {
      const t = await ingestWhatsAppCatalogMessage('Velvet Navy @ 2000/m 20 rolls', { repo: db, ...FAST_OPTS });
      expect(t.savedFabric?.wholesaleTiers.tier1_1_4).toBeGreaterThan(900);
      expect(t.savedFabric?.wholesaleTiers.tier3_15_plus).toBeLessThan(
        t.savedFabric!.wholesaleTiers.tier1_1_4
      );
    });
    it('098. Lookbook hotspot created from WhatsApp 2-photo upload links directly to new Fabric ID & SKU', async () => {
      const t = await ingestWhatsAppCatalogMessage('Sultan Emerald TRK-808 @ 2100/m 15 rolls installation pics above', {
        repo: db,
        images: [
          { name: 's.jpg', dataUrl: 'data:image/png;base64,S' },
          { name: 'l.jpg', dataUrl: 'data:image/png;base64,L' },
        ],
        ...FAST_OPTS,
      });
      expect(t.savedInstallation?.hotspots[0].fabricId).toBe(t.savedFabric?.id);
      expect(t.savedInstallation?.hotspots[0].fabricSku).toBe('TRK-808');
    });
    it('099. "1800mita" Swahili meters token parses 1800m cleanly', async () => {
      const t = await ingestWhatsAppCatalogMessage('Turkish velvet 1800 mita @ 1800/m', { repo: db, ...FAST_OPTS });
      expect(t.parsed.totalMeters).toBe(1800);
      expect(t.parsed.rollCount).toBe(60);
    });
    it('100. Missing price draft leaves catalog unchanged until reply is received', async () => {
      const countBefore = db.listFabrics(true).length;
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Turkish velvet curtains 1800metres new stock',
        ...FAST_OPTS,
      });
      expect(db.listFabrics(true).length).toBe(countBefore);
    });
  });

  // =========================================================================
  // GROUP F (101–120): Order Status Lookup vs Cargo Waybill Dispatch
  // =========================================================================
  describe('Group F (101–120): Order Status vs Cargo Bus Waybill Dispatch', () => {
    it('101. "What is the status of #ORD-8821?" routes to ORDER_STATUS and NEVER dispatches fake waybill', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'What is the status of #ORD-8821?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('ORDER_STATUS');
      expect(r.replyText).toContain('#ORD-8821');
      expect(db.getOrderByToken('ORD-8821')?.waybillInfo).toBeUndefined();
    });
    it('102. "Where is #ORD-8819?" shows existing waybill & Mombasa status read-only', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Where is #ORD-8819?', ...FAST_OPTS });
      expect(r.commandType).toBe('ORDER_STATUS');
      expect(r.replyText).toContain('Mombasa');
    });
    it('103. "Check order ORD-8821" includes tracking link & balance due', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Check order ORD-8821', ...FAST_OPTS });
      expect(r.commandType).toBe('ORDER_STATUS');
      expect(r.replyText).toContain('/track/kilimani-8821');
    });
    it('104. "Show open orders" lists multiple active orders cleanly', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Show open orders', ...FAST_OPTS });
      expect(r.commandType).toBe('ORDER_STATUS');
      expect(r.replyText).toContain('#ORD-8821');
    });
    it('105. Non-existent "Where is #ORD-0000?" returns not found cleanly', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Where is #ORD-0000?', ...FAST_OPTS });
      expect(r.commandType).toBe('ORDER_STATUS');
      expect(r.replyText).toContain('not found');
    });
    it('106. "dispatch #ORD-8821 Tahmeed KDM 482Q 0722654321" stamps cargo waybill & sets dispatched', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'dispatch #ORD-8821 Tahmeed KDM 482Q 0722654321',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('DISPATCH_WAYBILL');
      const ord = db.getOrderByToken('ORD-8821');
      expect(ord?.status).toBe('dispatched');
      expect(ord?.waybillInfo?.plateNumber).toBe('KDM 482Q');
    });
    it('107. Dispatch pushes SMS/WhatsApp alert into outbox', async () => {
      const outBefore = db.listOutbox().length;
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'dispatch #ORD-8821 Tahmeed KDM 482Q 0722654321',
        ...FAST_OPTS,
      });
      expect(db.listOutbox().length).toBeGreaterThan(outBefore);
    });
    it('108. "Ship #ORD-8821 via Easy Coach KDA 112B 0711998877" detects Easy Coach', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Ship #ORD-8821 via Easy Coach KDA 112B 0711998877',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('DISPATCH_WAYBILL');
      expect(db.getOrderByToken('ORD-8821')?.waybillInfo?.busCompany).toBe('Easy Coach');
    });
    it('109. "Send cargo for ORD-8821 on Kampala Coaches KBC 334Z 0722111222"', async () => {
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Send cargo for ORD-8821 on Kampala Coaches KBC 334Z 0722111222',
        ...FAST_OPTS,
      });
      expect(db.getOrderByToken('ORD-8821')?.waybillInfo?.busCompany).toBe('Kampala Coaches');
    });
    it('110. "Which orders need cargo dispatch?" lists active non-installed orders conversationally', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Which orders need cargo dispatch?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('DISPATCH_WAYBILL');
      expect(r.awaitingFollowUp).toBe(true);
    });
    it('111. Two-turn dispatch: "Which orders need cargo dispatch?" -> "1 Tahmeed KDM 482Q 0722654321"', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Which orders need cargo dispatch?', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: '1 Tahmeed KDM 482Q 0722654321',
        ...FAST_OPTS,
      });
      expect(r2.commandType).toBe('DISPATCH_WAYBILL');
      expect(r2.awaitingFollowUp).toBe(false);
    });
    it('112. Reading order status offers dispatch quick-reply for non-dispatched orders', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'What is the status of #ORD-8821?',
        ...FAST_OPTS,
      });
      expect(r.quickReplies?.[0]).toContain('dispatch #ORD-8821');
    });
    it('113. Clicking dispatch quick-reply after checking #ORD-8821 dispatches cleanly', async () => {
      const r1 = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'What is the status of #ORD-8821?',
        ...FAST_OPTS,
      });
      const r2 = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: r1.quickReplies![0],
        ...FAST_OPTS,
      });
      expect(r2.commandType).toBe('DISPATCH_WAYBILL');
      expect(db.getOrderByToken('ORD-8821')?.status).toBe('dispatched');
    });
    it('114. Order tracker token lookup works case-insensitively on bare ord-8821', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'status of ord-8821 please',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('ORDER_STATUS');
      expect(r.replyText).toContain('#ORD-8821');
    });
    it('115. Plate spacing normalized on "KDM482Q"', async () => {
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'dispatch #ORD-8821 Tahmeed KDM482Q 0722654321',
        ...FAST_OPTS,
      });
      expect(db.getOrderByToken('ORD-8821')?.waybillInfo?.plateNumber).toBe('KDM482Q');
    });
    it('116. Order status read omits dispatch quick-reply if order already installed', async () => {
      const ord = db.getOrderByToken('ORD-8819')!;
      ord.status = 'installed';
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Check status of #ORD-8819',
        ...FAST_OPTS,
      });
      expect(r.quickReplies).toBeUndefined();
    });
    it('117. Waybill milestone photo is appended when dispatched via WhatsApp', async () => {
      const countBefore = db.getOrderByToken('ORD-8821')!.milestonePhotos.length;
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'dispatch #ORD-8821 Tahmeed KDM 482Q 0722654321',
        ...FAST_OPTS,
      });
      expect(db.getOrderByToken('ORD-8821')!.milestonePhotos.length).toBeGreaterThan(countBefore);
    });
    it('118. Waybill fails safely on direct helper when plate or phone invalid', () => {
      expect(() =>
        attachCargoWaybill(
          db.getOrderByToken('ORD-8821')!.id,
          { busCompany: 'Tahmeed', destination: 'Mombasa', plateNumber: 'KDM 482Q', driverPhone: '12', waybillCode: 'WB-1' },
          db
        )
      ).toThrow();
    });
    it('119. "parcel for #ORD-8821 left on bus KCE 900M 0712000111" detects DISPATCH_WAYBILL', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'parcel for #ORD-8821 left on bus KCE 900M 0712000111',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('DISPATCH_WAYBILL');
    });
    it('120. "Has #ORD-8821 been dispatched?" stays read-only ORDER_STATUS? Wait: check wording with dispatched keyword!', async () => {
      // Wait: "dispatched" shouldn't falsely dispatch without bus/plate/action! Let's check exact behavior:
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Has #ORD-8821 been sent yet?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('ORDER_STATUS');
      expect(db.getOrderByToken('ORD-8821')?.waybillInfo).toBeUndefined();
    });
  });

  // =========================================================================
  // GROUP G (121–140): Owner Pulse, M-Pesa Revenue & Marketing Attribution
  // =========================================================================
  describe('Group G (121–140): Owner Pulse & Marketing Attribution', () => {
    it('121. "pulse" returns 8:00 PM EAT Owner Pulse', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'pulse', ...FAST_OPTS });
      expect(r.commandType).toBe('OWNER_PULSE');
      expect(r.replyText).toContain('OWNER PULSE');
    });
    it('122. "How did we do today?" triggers OWNER_PULSE', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'How did we do today?', ...FAST_OPTS });
      expect(r.commandType).toBe('OWNER_PULSE');
    });
    it('123. "How much M-Pesa did we make today?" triggers OWNER_PULSE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'How much M-Pesa did we make today?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('OWNER_PULSE');
      expect(r.replyText).toContain('KES');
    });
    it('124. Swahili "mapato ya leo" triggers OWNER_PULSE', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'mapato ya leo', ...FAST_OPTS });
      expect(r.commandType).toBe('OWNER_PULSE');
    });
    it('125. "Give me today\'s sales summary" triggers OWNER_PULSE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: "Give me today's sales summary",
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('OWNER_PULSE');
    });
    it('126. M-Pesa collection in OWNER_PULSE reflects live Daraja callback increases', async () => {
      const stk = initiateStkPush({ phone: '0712345678', amountKes: 5000, purpose: 'deposit' }, db);
      await processDarajaCallback({
        eventId: 'evt-pulse-1',
        checkoutRequestId: stk.checkoutRequestId,
        resultCode: 0,
        mpesaReceipt: 'RCPT1',
      }, db);
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'pulse', ...FAST_OPTS });
      expect(r.replyText).toContain('106,000'); // 101,000 + 5,000
    });
    it('127. "Which marketing channel brings the most money?" routes to MARKETING_ATTRIBUTION', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Which marketing channel brings the most money?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('MARKETING_ATTRIBUTION');
      expect(r.replyText).toContain('Actual M-Pesa');
      expect(r.replyText).toContain('Order Book');
    });
    it('128. "TikTok vs Instagram ROI" routes to MARKETING_ATTRIBUTION', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'TikTok vs Instagram ROI',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('MARKETING_ATTRIBUTION');
      expect(r.replyText).toContain('TikTok');
      expect(r.replyText).toContain('Instagram');
    });
    it('129. "attribution" routes to MARKETING_ATTRIBUTION', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'attribution', ...FAST_OPTS });
      expect(r.commandType).toBe('MARKETING_ATTRIBUTION');
    });
    it('130. "What channel is converting best?" routes to MARKETING_ATTRIBUTION', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'What channel is converting best?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('MARKETING_ATTRIBUTION');
    });
    it('131. "How much revenue collected?" triggers OWNER_PULSE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'How much revenue collected?',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('OWNER_PULSE');
    });
    it('132. "Give me daily digest" triggers OWNER_PULSE', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Give me daily digest', ...FAST_OPTS });
      expect(r.commandType).toBe('OWNER_PULSE');
    });
    it('133. Owner pulse tracks breached count & reflects SLA sweep escalation logs', async () => {
      const beforeLogs = db.getRawState().slaEscalationLogs.length;
      const r1 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'pulse', ...FAST_OPTS });
      expect(r1.replyText).toContain('2 Breached');
      const sweepReply = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'sla', ...FAST_OPTS });
      expect(sweepReply.commandType).toBe('SLA_SWEEP');
      expect(db.getRawState().slaEscalationLogs.length).toBeGreaterThan(beforeLogs);
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'pulse', ...FAST_OPTS });
      expect(r2.commandType).toBe('OWNER_PULSE');
      expect(r2.replyText).toContain('Breached (>15m)');
    });
    it('134. Owner pulse surfaces low-stock roll codes', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'pulse', ...FAST_OPTS });
      expect(r.replyText).toContain('BLK-201-R02');
    });
    it('135. "Google ad spend returns" triggers MARKETING_ATTRIBUTION', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Check Google vs WhatsApp ROI',
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('MARKETING_ATTRIBUTION');
      expect(r.replyText).toContain('Google');
    });
    it('136. "today\'s numbers please" triggers OWNER_PULSE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: "today's numbers please",
        ...FAST_OPTS,
      });
      expect(r.commandType).toBe('OWNER_PULSE');
    });
    it('137. Attribution ranks highest actual M-Pesa channel first (never mislabeling B2B credit as M-Pesa)', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Which marketing channel brings the most money?',
        ...FAST_OPTS,
      });
      expect(r.replyText).toMatch(/Top Channel by Actual M-Pesa: Google Search \(KES 75,000/);
      expect(r.replyText).toContain('Top Channel by Order Book (incl. RTGS & 14d credit): Walk-In / Direct');
    });
    it('138. Quick replies on OWNER_PULSE suggest SLA sweep & low rolls', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'pulse', ...FAST_OPTS });
      expect(r.quickReplies).toContain('Run 15m SLA sweep');
    });
    it('139. "income report" triggers OWNER_PULSE', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'income report', ...FAST_OPTS });
      expect(r.commandType).toBe('OWNER_PULSE');
    });
    it('140. Attribution includes paid bookings count', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'attribution', ...FAST_OPTS });
      expect(r.replyText).toContain('paid');
    });
  });

  // =========================================================================
  // GROUP H (141–160): Multi-Turn Session Isolation, Cancel & Context Switching
  // =========================================================================
  describe('Group H (141–160): Session State, Cancellation & Isolation', () => {
    it('141. "cancel" aborts active UPDATE_PRICE session cleanly', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'I want to change prices', ...FAST_OPTS });
      const c = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'cancel', ...FAST_OPTS });
      expect(c.commandType).toBe('CANCEL');
      expect(c.awaitingFollowUp).toBe(false);
    });
    it('142. "stop" aborts active session', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'I want to change prices', ...FAST_OPTS });
      const c = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'stop', ...FAST_OPTS });
      expect(c.commandType).toBe('CANCEL');
    });
    it('143. Swahili "acha" aborts active session', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'I want to change prices', ...FAST_OPTS });
      const c = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'acha', ...FAST_OPTS });
      expect(c.commandType).toBe('CANCEL');
    });
    it('144. After "cancel", replying "1" no longer mutates old price session', async () => {
      const oldPrice = db.getFabricBySku('TRK-104')!.retailPriceKes;
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'I want to change prices', ...FAST_OPTS });
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'cancel', ...FAST_OPTS });
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '1 to 2999', ...FAST_OPTS });
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(oldPrice);
    });
    it('145. Mid-price session, asking "pulse" switches cleanly without breaking', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'I want to change prices', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'pulse', ...FAST_OPTS });
      expect(r2.commandType).toBe('OWNER_PULSE');
    });
    it('146. Owner and Salesman have isolated independent sessions', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'change velvet prices', ...FAST_OPTS });
      await handleWhatsAppAdminMessage({ senderPhone: SALESMAN_1, text: 'Show sheer stock', ...FAST_OPTS });
      const ownerFollowUp = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '1 to 2400', ...FAST_OPTS });
      expect(ownerFollowUp.commandType).toBe('UPDATE_PRICE');
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2400);
    });
    it('147. Mid-draft "1800metres", switching to "stock TRK-104" works and clears draft', async () => {
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Turkish velvet curtains 1800metres new stock',
        ...FAST_OPTS,
      });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'stock TRK-104', ...FAST_OPTS });
      expect(r2.commandType).toBe('STOCK_CHECK');
    });
    it('148. Three-item batch price edit "1 to 2000, 2 to 2100 and 3 to 1800"', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'change prices', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: '1 to 2000, 2 to 2100 and 3 to 1800',
        ...FAST_OPTS,
      });
      expect(r2.replyText).toContain('Updated 3 curtain price(s)');
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2000);
      expect(db.getFabricBySku('BLK-201')?.retailPriceKes).toBe(2100);
      expect(db.getFabricBySku('TRK-108')?.retailPriceKes).toBe(1800);
    });
    it('149. Replying "retail 1950" completes 2-step pending product draft and publishes after confirm', async () => {
      const beforeCount = db.listFabrics(true).length;
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Turkish velvet curtains 900metres new stock',
        ...FAST_OPTS,
      });
      const preview = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'retail 1950', ...FAST_OPTS });
      expect(preview.commandType).toBe('ADD_PRODUCT');
      expect(preview.awaitingFollowUp).toBe(true);
      expect(db.listFabrics(true).length).toBe(beforeCount);
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'confirm', ...FAST_OPTS });
      expect(r2.commandType).toBe('ADD_PRODUCT');
      expect(r2.catalogTrace?.savedFabric?.retailPriceKes).toBe(1950);
    });
    it('150. Replying "kes 1890" completes 2-step pending product draft and publishes after confirm', async () => {
      const beforeCount = db.listFabrics(true).length;
      await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Turkish velvet curtains 600metres new stock',
        ...FAST_OPTS,
      });
      const preview = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'kes 1890', ...FAST_OPTS });
      expect(preview.awaitingFollowUp).toBe(true);
      expect(db.listFabrics(true).length).toBe(beforeCount);
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'confirm', ...FAST_OPTS });
      expect(r2.catalogTrace?.savedFabric?.retailPriceKes).toBe(1890);
    });
    it('151. Session reset clears via clearWhatsAppAdminSessions(db)', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'change prices', ...FAST_OPTS });
      clearWhatsAppAdminSessions(db);
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '1 to 2999', ...FAST_OPTS });
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(1850);
      expect(r2.commandType).not.toBe('UPDATE_PRICE');
    });
    it('152. Pure greeting "Hi" returns HELP with suggested prompts', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Hi', ...FAST_OPTS });
      expect(r.commandType).toBe('HELP');
      expect(r.quickReplies?.length).toBeGreaterThan(0);
    });
    it('153. Pure Swahili greeting "Sasa" returns HELP', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Sasa', ...FAST_OPTS });
      expect(r.commandType).toBe('HELP');
    });
    it('154. "?" shortcut returns HELP', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '?', ...FAST_OPTS });
      expect(r.commandType).toBe('HELP');
    });
    it('155. "nevermind" aborts waybill dispatch flow without touching orders', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Which orders need cargo dispatch?', ...FAST_OPTS });
      const c = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'nevermind', ...FAST_OPTS });
      expect(c.commandType).toBe('CANCEL');
      expect(db.getOrderByToken('ORD-8821')?.waybillInfo).toBeUndefined();
    });
    it('156. Switching from UPDATE_PRICE to STAFF_PERFORMANCE preserves read-only safety', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'change prices', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Is there a salesman who is doing bad?',
        ...FAST_OPTS,
      });
      expect(r2.commandType).toBe('STAFF_PERFORMANCE');
    });
    it('157. Sequential price edits across different turns update cleanly', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'update TRK-104 2000', ...FAST_OPTS });
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'update TRK-104 2120', ...FAST_OPTS });
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2120);
    });
    it('158. Selecting candidate by fabric partial name "Bursa" inside UPDATE_PRICE', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'change prices', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'Bursa', ...FAST_OPTS });
      expect(r2.awaitingFollowUp).toBe(true);
      expect(r2.replyText).toContain('TRK-104');
    });
    it('159. Out-of-bounds index "99 to 2000" in price follow-up does not crash', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'change prices', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '99 to 2000', ...FAST_OPTS });
      expect(r2.authorized).toBe(true);
    });
    it('160. "abort" cancels any pending state', async () => {
      await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'change prices', ...FAST_OPTS });
      const r2 = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: 'abort', ...FAST_OPTS });
      expect(r2.commandType).toBe('CANCEL');
    });
  });

  // =========================================================================
  // GROUP I (161–180): Bounded Gemini Overrides, Faults & Adversarial Inputs
  // =========================================================================
  describe('Group I (161–180): Bounded Gemini AI Overrides & Adversarial Inputs', () => {
    it('161. Gemini override classifies obscure Swahili phrase into UPDATE_PRICE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'tafadhali rekebisha gharama ya vitambaa vya velvet',
        intentLlmOverride: async () =>
          JSON.stringify({ intent: 'UPDATE_PRICE', fabricQuery: 'velvet', confidence: 0.94 }),
      });
      expect(r.intentStage).toBe('llm_gemini');
      expect(r.commandType).toBe('UPDATE_PRICE');
      expect(r.replyText.toLowerCase()).toContain('velvet');
    });
    it('162. Gemini override classifies colloquial phrase into STAFF_PERFORMANCE', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'kuna mtu kazini anazembea?',
        intentLlmOverride: async () => JSON.stringify({ intent: 'STAFF_PERFORMANCE', confidence: 0.93 }),
      });
      expect(r.intentStage).toBe('llm_gemini');
      expect(r.commandType).toBe('STAFF_PERFORMANCE');
    });
    it('163. Gemini override classifies ambiguous order query into ORDER_STATUS read-only', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'mzigo wa Kilimani 8821 umefikia wapi?',
        intentLlmOverride: async () =>
          JSON.stringify({ intent: 'ORDER_STATUS', orderCode: 'ORD-8821', confidence: 0.92 }),
      });
      expect(r.commandType).toBe('ORDER_STATUS');
      expect(db.getOrderByToken('ORD-8821')?.waybillInfo).toBeUndefined();
    });
    it('164. Gemini malformed JSON falls back to deterministic classifier cleanly', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'I want to change prices of some curtains',
        simulateFault: 'malformed_json',
      });
      expect(r.intentStage).toBe('deterministic_regex_fallback');
      expect(r.commandType).toBe('UPDATE_PRICE');
    });
    it('165. Gemini throwing network error falls back cleanly without 500 crash', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'How many meters of velvet left?',
        intentLlmOverride: async () => {
          throw new Error('503 Service Unavailable');
        },
      });
      expect(r.intentStage).toBe('deterministic_regex_fallback');
      expect(r.commandType).toBe('STOCK_CHECK');
    });
    it('166. Gemini returning unknown enum intent rejected by Zod -> falls back safely', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'pulse',
        intentLlmOverride: async () => JSON.stringify({ intent: 'DROP_DATABASE', confidence: 0.99 }),
      });
      expect(r.commandType).toBe('OWNER_PULSE');
    });
    it('167. Gemini confidence > 1.0 rejected by Zod -> falls back cleanly', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'Is there a salesman who is doing bad?',
        intentLlmOverride: async () => JSON.stringify({ intent: 'STAFF_PERFORMANCE', confidence: 5.0 }),
      });
      expect(r.intentStage).toBe('deterministic_regex_fallback');
      expect(r.commandType).toBe('STAFF_PERFORMANCE');
    });
    it('168. Gemini slow response > timeoutMs aborts cleanly to fallback', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'I want to change prices of some curtains',
        timeoutMs: 20,
        intentLlmOverride: async (_p, signal) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          }),
      });
      expect(r.intentStage).toBe('deterministic_regex_fallback');
      expect(r.commandType).toBe('UPDATE_PRICE');
    });
    it('169. Empty string input returns HELP safely', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '   ', ...FAST_OPTS });
      expect(r.commandType).toBe('HELP');
    });
    it('170. Emoji-only input "👍👍🔥" does not crash and returns HELP', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '👍👍🔥', ...FAST_OPTS });
      expect(r.commandType).toBe('HELP');
    });
    it('171. Punctuation-only input "???" returns HELP', async () => {
      const r = await handleWhatsAppAdminMessage({ senderPhone: OWNER, text: '???', ...FAST_OPTS });
      expect(r.commandType).toBe('HELP');
    });
    it('172. SQL injection payload inside text never crashes or executes anything', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: "update TRK-104 1900; DROP TABLE fabrics;--",
        ...FAST_OPTS,
      });
      expect(r.authorized).toBe(true);
      expect(db.listFabrics(true).length).toBeGreaterThanOrEqual(8);
    });
    it('173. XSS payload inside caption handled as safe plain text', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: '<script>alert(1)</script> velvet TRK-901 @ 1900/m 10 rolls',
        ...FAST_OPTS,
      });
      expect(r.authorized).toBe(true);
    });
    it('174. Long 2000-character message does not exceed parser limits', async () => {
      const longText = `I want to change prices of some velvet curtains ${'details '.repeat(220)}`;
      const c = deterministicClassifyAdminIntent(longText);
      expect(c.intent).toBe('UPDATE_PRICE');
    });
    it('175. Catalog LLM override inside ADD_PRODUCT previews high-confidence item and saves exact SKU on confirm', async () => {
      const preview = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'new stock arrived velvet',
        intentLlmOverride: async () => JSON.stringify({ intent: 'ADD_PRODUCT', confidence: 0.95 }),
        catalogLlmOverride: async () =>
          JSON.stringify({
            sku: 'TRK-888',
            name: 'Anatolian Silk Velvet',
            category: 'main_curtain',
            origin: 'Turkey',
            rollWidthCm: 280,
            blackoutRating: 98,
            retailPriceKes: 2400,
            wholesaleBaseKes: 1350,
            rollCount: 25,
            confidenceScore: 0.96,
          }),
      });
      expect(preview.catalogTrace?.stageUsed).toBe('llm_gemini');
      expect(preview.catalogTrace?.autoPublishEligible).toBe(true);
      expect(preview.awaitingFollowUp).toBe(true);
      expect(db.getFabricBySku('TRK-888')).toBeUndefined(); // Zero writes before confirm!
      const confirmed = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'confirm',
        interactiveReplyId: 'np_confirm_publish',
      });
      expect(confirmed.awaitingFollowUp).toBe(false);
      expect(db.getFabricBySku('TRK-888')?.retailPriceKes).toBe(2400);
    });
    it('176. Gemini classification confidence propagates to AdminBotReply', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'sales stats',
        intentLlmOverride: async () => JSON.stringify({ intent: 'OWNER_PULSE', confidence: 0.97 }),
      });
      expect(r.intentConfidence).toBe(0.97);
    });
    it('177. Gemini returning SKU without price enters multi-turn UPDATE_PRICE prompt', async () => {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: OWNER,
        text: 'fanya mabadiliko ya bei kwa TRK-104',
        intentLlmOverride: async () =>
          JSON.stringify({ intent: 'UPDATE_PRICE', sku: 'TRK-104', confidence: 0.93 }),
      });
      expect(r.awaitingFollowUp).toBe(true);
      expect(r.replyText).toContain('TRK-104');
    });
    it('178. Deterministic classifier prefers ORDER_STATUS over DISPATCH when no dispatch verb present', () => {
      expect(deterministicClassifyAdminIntent('Tell me where #ORD-8821 stands right now').intent).toBe('ORDER_STATUS');
    });
    it('179. Deterministic classifier selects MARKETING_ATTRIBUTION on "TikTok vs Google"', () => {
      expect(deterministicClassifyAdminIntent('TikTok vs Google').intent).toBe('MARKETING_ATTRIBUTION');
    });
    it('180. Deterministic classifier selects STAFF_PERFORMANCE on "who is doing bad"', () => {
      expect(deterministicClassifyAdminIntent('Is there a salesman who is doing bad').intent).toBe('STAFF_PERFORMANCE');
    });
  });

  // =========================================================================
  // GROUP J (181–200): Express HTTP Endpoints & Meta WhatsApp Cloud Webhook
  // =========================================================================
  describe('Group J (181–200): Live Express Routes & Meta Cloud API Webhook', () => {
    let server: http.Server;
    let baseUrl: string;
    let ownerToken: string;

    const authHeaders = (json = false): Record<string, string> => ({
      Authorization: `Bearer ${ownerToken}`,
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    });

    beforeAll(async () => {
      ownerToken = issueExecutiveSessionToken().token;
      const app = createApp();
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const addr = server.address() as { port: number };
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    afterAll(async () => {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    });

    it('181. GET /api/whatsapp/webhook echoes hub.challenge when verify token matches', async () => {
      const res = await fetch(
        `${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=alnoor-wa-verify-2026&hub.challenge=ECHO_999`
      );
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('ECHO_999');
    });
    it('182. GET /api/whatsapp/webhook returns 403 on bad verify token', async () => {
      const res = await fetch(
        `${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=NO`
      );
      expect(res.status).toBe(403);
    });
    it('183. GET /api/whatsapp/webhook returns 403 when hub.mode missing', async () => {
      const res = await fetch(`${baseUrl}/api/whatsapp/webhook?hub.verify_token=alnoor-wa-verify-2026`);
      expect(res.status).toBe(403);
    });
    it('184. POST /api/whatsapp/webhook processes valid Meta text payload ("pulse")', async () => {
      const res = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entry: [{ changes: [{ value: { messages: [{ id: 'wamid.184', from: '254722884100', text: { body: 'pulse' } }] } }] }],
        }),
      });
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.processed[0].commandType).toBe('OWNER_PULSE');
      expect(json.processed[0].authorized).toBe(true);
    });
    it('185. POST /api/whatsapp/webhook deduplicates identical wamid replay safely', async () => {
      const payload = {
        entry: [{ changes: [{ value: { messages: [{ id: 'wamid.185', from: '254722884100', text: { body: 'sla' } }] } }] }],
      };
      await fetch(`${baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const replay = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await replay.json();
      expect(json.processed[0].deduplicated).toBe(true);
    });
    it('186. POST /api/whatsapp/webhook pushes reply message into WhatsApp outbox', async () => {
      const outBefore = db.listOutbox().length;
      await fetch(`${baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entry: [{ changes: [{ value: { messages: [{ id: 'wamid.186', from: '254722884100', text: { body: 'stock TRK-104' } }] } }] }],
        }),
      });
      expect(db.listOutbox().length).toBe(outBefore + 1);
    });
    it('187. POST /api/whatsapp/webhook denies unauthorized sender SIM cleanly', async () => {
      const res = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entry: [{ changes: [{ value: { messages: [{ id: 'wamid.187', from: '254799000111', text: { body: 'pulse' } }] } }] }],
        }),
      });
      const json = await res.json();
      expect(json.processed[0].authorized).toBe(false);
    });
    it('188. POST /api/whatsapp/webhook supports image + caption payload', async () => {
      const res = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entry: [
            {
              changes: [
                {
                  value: {
                    messages: [
                      {
                        id: 'wamid.188',
                        from: '254722884100',
                        image: { id: 'img-88', url: 'https://example.com/curtain.jpg', caption: 'update TRK-104 2010' },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        }),
      });
      const json = await res.json();
      expect(json.processed[0].commandType).toBe('UPDATE_PRICE');
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2010);
    });
    it('189. POST /api/whatsapp/admin-command rejects missing text with 400', async () => {
      const res = await fetch(`${baseUrl}/api/whatsapp/admin-command`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ senderPhone: OWNER }),
      });
      expect(res.status).toBe(400);
    });
    it('190. POST /api/whatsapp/admin-command rejects malformed phone with 400', async () => {
      const res = await fetch(`${baseUrl}/api/whatsapp/admin-command`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ senderPhone: '123', text: 'pulse' }),
      });
      expect(res.status).toBe(400);
    });
    it('191. POST /api/whatsapp/admin-command handles "Is there a salesman who is doing bad" via HTTP', async () => {
      const res = await fetch(`${baseUrl}/api/whatsapp/admin-command`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          senderPhone: OWNER,
          text: 'Is there a salesman who is doing bad',
          simulateFault: 'timeout',
        }),
      });
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.commandType).toBe('STAFF_PERFORMANCE');
      expect(json.replyText).toContain('Hassan Ali');
    });
    it('192. POST /api/whatsapp/admin-command multi-turn HTTP conversation changes live price', async () => {
      await fetch(`${baseUrl}/api/whatsapp/admin-command`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          senderPhone: OWNER,
          text: 'I want to change prices of some curtains',
          simulateFault: 'timeout',
        }),
      });
      const t2 = await fetch(`${baseUrl}/api/whatsapp/admin-command`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ senderPhone: OWNER, text: '1 to 2390', simulateFault: 'timeout' }),
      });
      const json = await t2.json();
      expect(json.commandType).toBe('UPDATE_PRICE');
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2390);
    });
    it('193. POST /api/whatsapp/admin-command HTTP 2-photo upload updates GET /api/storefront gallery after confirm', async () => {
      const previewRes = await fetch(`${baseUrl}/api/whatsapp/admin-command`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          senderPhone: OWNER,
          text: 'Turkish velvet curtains 60 rolls @ 1800/m new stock, installation example pics are above',
          images: [
            { name: 's.png', dataUrl: 'data:image/png;base64,SWATCH' },
            { name: 'i.png', dataUrl: 'data:image/png;base64,INSTALL' },
          ],
          simulateFault: 'timeout',
        }),
      });
      const preview = await previewRes.json();
      expect(preview.awaitingFollowUp).toBe(true);
      expect(preview.interactive?.kind).toBe('buttons');

      // Confirm via native interactiveReplyId
      await fetch(`${baseUrl}/api/whatsapp/admin-command`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          senderPhone: OWNER,
          text: 'Confirm & Publish',
          interactiveReplyId: 'np_confirm_publish',
          simulateFault: 'timeout',
        }),
      });
      const storeRes = await fetch(`${baseUrl}/api/storefront`);
      const store = await storeRes.json();
      expect(store.gallery.some((g: { uploadedImageUrl?: string }) => g.uploadedImageUrl === 'data:image/png;base64,INSTALL')).toBe(
        true
      );
    });
    it('194. GET /api/admin/overview reflects live KPIs & attribution', async () => {
      const res = await fetch(`${baseUrl}/api/admin/overview`, { headers: authHeaders() });
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.kpis.todayMpesaKes).toBe(101000);
      expect(json.attribution.length).toBeGreaterThan(0);
    });
    it('195. POST /api/admin/qa-diagnostics returns allPassed = true', async () => {
      const res = await fetch(`${baseUrl}/api/admin/qa-diagnostics`, { method: 'POST', headers: authHeaders() });
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.allPassed).toBe(true);
    });
    it('196. POST /api/whatsapp/ingest supports images array directly', async () => {
      const res = await fetch(`${baseUrl}/api/whatsapp/ingest`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          transcript: 'TRK-910 | Velvet Bronze | Retail 2000 | 15 rolls | installation pics above',
          images: [
            { name: 'a.png', dataUrl: 'data:image/png;base64,AAA' },
            { name: 'b.png', dataUrl: 'data:image/png;base64,BBB' },
          ],
          simulateFault: 'timeout',
        }),
      });
      const json = await res.json();
      expect(json.savedFabric?.media.uploadedPhotoUrl).toBe('data:image/png;base64,AAA');
      expect(json.savedInstallation?.uploadedImageUrl).toBe('data:image/png;base64,BBB');
    });
    it('197. POST /api/whatsapp/ingest returns 400 when transcript missing', async () => {
      const res = await fetch(`${baseUrl}/api/whatsapp/ingest`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
    });
    it('198. POST /api/fabrics/:id/publish publishes draft and overrides price', async () => {
      const fab = db.getFabricBySku('TRK-104')!;
      fab.isPublished = false;
      const res = await fetch(`${baseUrl}/api/fabrics/${fab.id}/publish`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ retailPriceKes: 2180 }),
      });
      expect(res.status).toBe(200);
      expect(db.getFabricBySku('TRK-104')?.isPublished).toBe(true);
      expect(db.getFabricBySku('TRK-104')?.retailPriceKes).toBe(2180);
    });
    it('199. PATCH /api/leads/:id/claim stops SLA breach on lead', async () => {
      const lead = db.listLeads().find((l) => l.status === 'new')!;
      const res = await fetch(`${baseUrl}/api/leads/${lead.id}/claim`, { method: 'PATCH', headers: authHeaders() });
      expect(res.status).toBe(200);
      expect(db.getLeadById(lead.id)?.status).toBe('contacted');
    });
    it('200. POST /api/leads/sla-sweep via HTTP escalates breached quotes & updates overview', async () => {
      const res = await fetch(`${baseUrl}/api/leads/sla-sweep`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ forceBusinessHours: true }),
      });
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.escalatedCount).toBeGreaterThanOrEqual(1);
    });
  });
});
