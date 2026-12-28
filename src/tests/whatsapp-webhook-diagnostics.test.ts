import http from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.ts';
import { issueExecutiveSessionToken } from '../lib/admin-auth.ts';
import { handleWhatsAppAdminMessage } from '../lib/ai/whatsapp-admin-router.ts';
import { db } from '../lib/db/repository.ts';

describe('WhatsApp webhook Meta Error 131052 recovery & diagnostics hardening', () => {
  let server: http.Server;
  let baseUrl = '';
  let ownerToken = '';

  beforeAll(async () => {
    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    ownerToken = issueExecutiveSessionToken().token;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    delete process.env.ADMIN_WHATSAPP_PHONES;
  });

  beforeEach(() => {
    db.getShop().adminWhatsappPhones = ['254722884100'];
    delete process.env.META_APP_SECRET;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  });

  it('1. Auto-replies with recovery instructions on Meta status failed code 131052 and deduplicates replays', async () => {
    const beforeOutbox = db.listOutbox().length;
    const statusId = `wamid.131052_${Date.now()}`;
    const payload = {
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [
                  {
                    id: statusId,
                    status: 'failed',
                    recipient_id: '254722884100',
                    errors: [
                      {
                        code: 131052,
                        title: 'Media download error',
                        message: 'Media download error',
                        error_data: { details: 'Failed to download incoming media due to internal error.' },
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const res1 = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json1 = await res1.json();
    expect(res1.status).toBe(200);
    expect(json1.processed[0].commandType).toBe('META_MEDIA_ERROR_131052');
    expect(db.listOutbox().length).toBe(beforeOutbox + 1);
    const newest = db.listOutbox()[0];
    expect(newest.message).toContain('code 131052');
    expect(newest.message).toContain('fresh photo');

    // Replay of the exact same failed status ID should NOT spam a second reply
    const res2 = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(res2.status).toBe(200);
    expect(db.listOutbox().length).toBe(beforeOutbox + 1);
  });

  it('2. Does not send 131052 recovery reply to unauthorized recipients', async () => {
    const beforeOutbox = db.listOutbox().length;
    const res = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  statuses: [
                    {
                      id: `wamid.unauth_${Date.now()}`,
                      status: 'failed',
                      recipient_id: '254700111222',
                      errors: [{ code: 131052, title: 'Media download error', message: 'Media download error' }],
                    },
                  ],
                },
              },
            ],
          },
        ],
      }),
    });
    expect(res.status).toBe(200);
    expect(db.listOutbox().length).toBe(beforeOutbox);
  });

  it('3. Handles inbound messages[] with errors[0].code 131052 and sends recovery reply', async () => {
    const beforeOutbox = db.listOutbox().length;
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
                      id: `wamid.msgerr_${Date.now()}`,
                      from: '254722884100',
                      type: 'unsupported',
                      errors: [
                        {
                          code: 131052,
                          title: 'Media download error',
                          error_data: { details: 'Unable to download forwarded image.' },
                        },
                      ],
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
    expect(res.status).toBe(200);
    expect(json.processed[0].commandType).toBe('META_MEDIA_ERROR');
    expect(db.listOutbox().length).toBe(beforeOutbox + 1);
    expect(db.listOutbox()[0].message).toContain('Unable to download forwarded image');
  });

  it('4. Delivery ticks (sent/delivered/read) never evict actionable message/error events from diagnostics', async () => {
    // Send one real message
    await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [{ id: `wamid.keep_${Date.now()}`, from: '254722884100', type: 'text', text: { body: 'pulse' } }],
                },
              },
            ],
          },
        ],
      }),
    });

    // Flood with 25 routine delivery ticks
    const statuses = Array.from({ length: 25 }, (_, i) => ({
      id: `wamid.tick_${i}`,
      status: i % 3 === 0 ? 'sent' : i % 3 === 1 ? 'delivered' : 'read',
      recipient_id: '254722884100',
    }));
    await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entry: [{ changes: [{ value: { statuses } }] }] }),
    });

    const diagRes = await fetch(`${baseUrl}/api/admin/whatsapp/diagnostics`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(diagRes.status).toBe(200);
    const diag = await diagRes.json();

    expect(diag.cloudinaryConfigured).toBeDefined();
    expect(diag.hasVerifyToken).toBeDefined();
    expect(diag.hasAppSecret).toBeDefined();
    expect(diag.adminPhoneCount).toBeGreaterThanOrEqual(1);
    expect(diag.callbackUrlHint).toContain('/api/whatsapp/webhook');

    const msgEvent = diag.recentEvents.find((ev: { type: string; commandType?: string }) => ev.type === 'message' && ev.commandType === 'OWNER_PULSE');
    expect(msgEvent).toBeTruthy();

    const errEvent = diag.recentEvents.find((ev: { errorCode?: number }) => Number(ev.errorCode) === 131052);
    expect(errEvent).toBeTruthy();
    expect(errEvent.errorDetails).toBeTruthy();

    const routineTicks = diag.recentEvents.filter((ev: { type: string; ok: boolean }) => ev.type === 'status' && ev.ok);
    expect(routineTicks.length).toBeLessThanOrEqual(15);
  });

  it('5. Safely handles non-East-Africa allowlisted admin phone without throwing PhoneValidationError', async () => {
    process.env.ADMIN_WHATSAPP_PHONES = '447700900123';
    const reply = await handleWhatsAppAdminMessage(
      {
        senderPhone: '+447700900123',
        text: '',
        images: [{ name: 'uk-admin.jpg', dataUrl: 'https://res.cloudinary.com/demo/image/upload/uk-admin.jpg' }],
        simulateFault: 'timeout',
      },
      db
    );
    expect(reply.authorized).toBe(true);
    expect(reply.commandType).toBe('ADD_PRODUCT');
    expect(reply.replyText).toContain('Photo received!');
  });
});
