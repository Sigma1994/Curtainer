import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { db } from '../lib/db/repository.ts';
import { issueExecutiveSessionToken } from '../lib/admin-auth.ts';
import {
  assessPhotoQuality,
  buildCloudinaryPublicId,
  buildFabricPhotoAltText,
  buildResponsiveSrcSet,
  getFabricGalleryByRole,
  inferPhotoRoleFromCaption,
  removeFabricPhotoAsset,
  transformCloudinaryPreset,
  upsertFabricPhotoAsset,
} from '../lib/media/photo-standards.ts';
import { clearWhatsAppAdminSessions, handleWhatsAppAdminMessage } from '../lib/ai/whatsapp-admin-router.ts';
import { createApp } from '../../server.ts';

describe('Standardized Photo Pipeline, Cloudinary Presets & Multi-Slot Gallery', () => {
  beforeEach(() => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
    clearWhatsAppAdminSessions(db);
  });

  it('1. Applies standardized Cloudinary presets and strips prior transforms without double-stacking', () => {
    const alreadyTransformed =
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_1200,c_limit/v1712345678/al-noor/fabrics/TRK-104/hero.jpg';

    expect(transformCloudinaryPreset(alreadyTransformed, 'card4x5')).toBe(
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto:good,ar_4:5,c_fill,g_auto,w_600/v1712345678/al-noor/fabrics/TRK-104/hero.jpg'
    );
    expect(transformCloudinaryPreset(alreadyTransformed, 'macro4x5')).toBe(
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto:good,ar_4:5,c_fill,g_auto,e_sharpen:40,w_720/v1712345678/al-noor/fabrics/TRK-104/hero.jpg'
    );
    expect(transformCloudinaryPreset(alreadyTransformed, 'thumb1x1')).toBe(
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,ar_1:1,c_fill,g_auto,w_200/v1712345678/al-noor/fabrics/TRK-104/hero.jpg'
    );
    expect(transformCloudinaryPreset(alreadyTransformed, 'lookbook4x3')).toBe(
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto:good,ar_4:3,c_fill,g_auto,w_800/v1712345678/al-noor/fabrics/TRK-104/hero.jpg'
    );
    expect(transformCloudinaryPreset(alreadyTransformed, 'zoom')).toBe(
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto:best,c_limit,w_1800/v1712345678/al-noor/fabrics/TRK-104/hero.jpg'
    );

    // Non-Cloudinary URLs and data URLs pass through safely untouched
    const ext = 'https://cdn.example.com/curtain.jpg';
    expect(transformCloudinaryPreset(ext, 'card4x5')).toBe(ext);
    const dataUrl = 'data:image/jpeg;base64,/9j/4AAQ';
    expect(transformCloudinaryPreset(dataUrl, 'card4x5')).toBe(dataUrl);
  });

  it('2. Builds responsive srcset/sizes for Cloudinary URLs and safe fallback for external URLs', () => {
    const raw = 'https://res.cloudinary.com/demo/image/upload/v123/al-noor/room.jpg';
    const look = buildResponsiveSrcSet(raw, 'lookbook4x3');
    expect(look.src).toContain('ar_4:3,c_fill,g_auto,w_800');
    expect(look.srcSet).toContain('480w');
    expect(look.srcSet).toContain('800w');
    expect(look.srcSet).toContain('1200w');
    expect(look.sizes).toBeTruthy();

    const ext = buildResponsiveSrcSet('https://cdn.example.com/room.jpg', 'lookbook4x3');
    expect(ext.src).toBe('https://cdn.example.com/room.jpg');
    expect(ext.srcSet).toBeUndefined();
  });

  it('3. Generates consistent Cloudinary public IDs and descriptive SEO alt text per slot', () => {
    expect(buildCloudinaryPublicId('trk-104', 'hero')).toBe('TRK-104-hero');
    expect(buildCloudinaryPublicId('trk-104', 'macro')).toBe('TRK-104-macro');
    expect(buildCloudinaryPublicId('trk-104', 'installation', 2)).toBe('TRK-104-room-02');

    const fab = db.getFabricBySku('TRK-104')!;
    expect(buildFabricPhotoAltText(fab, 'hero')).toContain('TRK-104');
    expect(buildFabricPhotoAltText(fab, 'macro')).toContain('weave and texture close-up');
    expect(buildFabricPhotoAltText(fab, 'light_test')).toContain('blackout');
    expect(buildFabricPhotoAltText(fab, 'installation')).toContain('Nairobi home');
  });

  it('4. Detects low resolution, orientation mismatches, and oversized files accurately', () => {
    expect(assessPhotoQuality({ width: 1200, height: 1500, role: 'hero' }).ok).toBe(true);
    expect(assessPhotoQuality({ width: 1200, height: 900, role: 'installation' }).ok).toBe(true);

    const lowRes = assessPhotoQuality({ width: 320, height: 400, role: 'hero' });
    expect(lowRes.resolutionOk).toBe(false);
    expect(lowRes.warnings[0]).toContain('Low resolution');

    const wrongOrientLookbook = assessPhotoQuality({ width: 800, height: 1400, role: 'installation' });
    expect(wrongOrientLookbook.orientationOk).toBe(false);
    expect(wrongOrientLookbook.warnings[0]).toContain('4:3 Lookbook');

    const wrongOrientHero = assessPhotoQuality({ width: 1920, height: 800, role: 'hero' });
    expect(wrongOrientHero.orientationOk).toBe(false);
    expect(wrongOrientHero.warnings[0]).toContain('4:5 Hero Drape');

    const tooBig = assessPhotoQuality({ role: 'hero', sizeBytes: 10 * 1024 * 1024 });
    expect(tooBig.ok).toBe(false);
    expect(tooBig.warnings[0]).toContain('8 MB');
  });

  it('5. Infers photo roles from filenames/hints/position and keeps legacy media fields in sync', () => {
    expect(inferPhotoRoleFromCaption({ name: 'seashell-01.jpg', index: 0 })).toBe('hero');
    expect(inferPhotoRoleFromCaption({ name: 'seashell-02.jpg', index: 1 })).toBe('macro');
    expect(inferPhotoRoleFromCaption({ name: 'seashell-03.jpg', index: 2 })).toBe('installation');
    expect(inferPhotoRoleFromCaption({ name: 'kilimani-living-room.jpg', index: 0 })).toBe('installation');
    expect(inferPhotoRoleFromCaption({ name: 'velvet-weave-closeup.jpg', index: 2 })).toBe('macro');
    expect(inferPhotoRoleFromCaption({ name: 'torch-test-proof.jpg', index: 1 })).toBe('light_test');

    const fab = db.getFabricBySku('TRK-104')!;
    let media = upsertFabricPhotoAsset(fab.media, {
      id: 'p-hero',
      role: 'hero',
      url: 'https://res.cloudinary.com/demo/image/upload/v1/hero.jpg',
      altText: 'Hero',
      uploadedAt: '2026-06-15T10:00:00Z',
    });
    media = upsertFabricPhotoAsset(media, {
      id: 'p-macro',
      role: 'macro',
      url: 'https://res.cloudinary.com/demo/image/upload/v1/macro.jpg',
      altText: 'Macro',
      uploadedAt: '2026-06-15T10:00:00Z',
    });
    media = upsertFabricPhotoAsset(media, {
      id: 'p-room-1',
      role: 'installation',
      url: 'https://res.cloudinary.com/demo/image/upload/v1/room1.jpg',
      altText: 'Room 1',
      uploadedAt: '2026-06-15T10:00:00Z',
    });
    expect(media.uploadedPhotoUrl).toBe('https://res.cloudinary.com/demo/image/upload/v1/hero.jpg');
    expect(media.installationPhotoUrls).toEqual(['https://res.cloudinary.com/demo/image/upload/v1/room1.jpg']);

    const grouped = getFabricGalleryByRole(media);
    expect(grouped.hero?.id).toBe('p-hero');
    expect(grouped.macro?.id).toBe('p-macro');
    expect(grouped.installations.length).toBe(1);

    // Replacing hero replaces singleton slot without duplicating
    media = upsertFabricPhotoAsset(media, {
      id: 'p-hero-2',
      role: 'hero',
      url: 'https://res.cloudinary.com/demo/image/upload/v2/hero.jpg',
      altText: 'Hero 2',
      uploadedAt: '2026-06-15T10:05:00Z',
    });
    expect(media.photos?.filter((p) => p.role === 'hero').length).toBe(1);
    expect(media.uploadedPhotoUrl).toBe('https://res.cloudinary.com/demo/image/upload/v2/hero.jpg');

    // Removing room cleans up installationPhotoUrls
    media = removeFabricPhotoAsset(media, 'p-room-1');
    expect(media.installationPhotoUrls).toEqual([]);
  });

  it('6. WhatsApp multi-photo publish assigns Hero/Macro/Installed slots, flags low-res photo tip, and stores structured metadata', async () => {
    const preview = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Seashell Embossed Cream, 1950/m, 8 rolls',
      images: [
        { name: 'seashell-front.jpg', dataUrl: 'https://res.cloudinary.com/demo/image/upload/v1/front.jpg', width: 400, height: 500 },
        { name: 'seashell-weave-closeup.jpg', dataUrl: 'https://res.cloudinary.com/demo/image/upload/v1/macro.jpg', width: 1200, height: 1500 },
        { name: 'kilimani-living-room.jpg', dataUrl: 'https://res.cloudinary.com/demo/image/upload/v1/room.jpg', width: 1600, height: 1200 },
      ],
      simulateFault: 'timeout',
    });
    expect(preview.commandType).toBe('ADD_PRODUCT');
    expect(preview.replyText).toContain('Hero Drape · Weave Macro · Installed Room');
    expect(preview.replyText).toContain('Photo Tip:');
    expect(preview.replyText).toContain('Low resolution');

    const pub = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Confirm & Publish',
      interactiveReplyId: 'np_confirm_publish',
      simulateFault: 'timeout',
    });
    expect(pub.awaitingFollowUp).toBe(false);
    const saved = pub.catalogTrace?.savedFabric!;
    expect(saved.media.photos?.map((p) => p.role)).toEqual(['hero', 'macro', 'installation']);
    expect(saved.media.uploadedPhotoUrl).toBe('https://res.cloudinary.com/demo/image/upload/v1/front.jpg');
    expect(saved.media.installationPhotoUrls).toEqual(['https://res.cloudinary.com/demo/image/upload/v1/room.jpg']);
    expect(saved.media.photos?.[0].altText).toContain(saved.sku);
  });

  describe('Live Express HTTP photo slot endpoints', () => {
    let server: Server;
    let baseUrl = '';
    let token = '';

    beforeAll(async () => {
      token = issueExecutiveSessionToken().token;
      const app = createApp();
      server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterAll(async () => {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it('7. POST /api/media/upload attaches structured role slots with quality warnings and DELETE /api/fabrics/:id/photos removes them cleanly', async () => {
      const trk = db.getFabricBySku('TRK-104')!;

      // Upload macro slot via external URL + dimensions that trigger low-res tip
      const up1 = await fetch(`${baseUrl}/api/media/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          externalUrl: 'https://res.cloudinary.com/demo/image/upload/v1/trk104-macro.jpg',
          targetType: 'fabric',
          targetId: trk.id,
          role: 'macro',
          width: 450,
          height: 560,
        }),
      });
      expect(up1.status).toBe(201);
      const j1 = await up1.json();
      expect(j1.asset.role).toBe('macro');
      expect(j1.qualityWarnings.length).toBeGreaterThan(0);
      expect(j1.photoAsset.altText).toContain('TRK-104');

      // Upload horizontal installed room photo (clean pass)
      const up2 = await fetch(`${baseUrl}/api/media/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          externalUrl: 'https://res.cloudinary.com/demo/image/upload/v1/trk104-room.jpg',
          targetType: 'fabric',
          targetId: trk.id,
          role: 'installation',
          width: 1600,
          height: 1200,
        }),
      });
      expect(up2.status).toBe(201);
      const j2 = await up2.json();
      expect(j2.qualityWarnings.length).toBe(0);
      expect(j2.media.installationPhotoUrls.length).toBe(1);

      // Delete the macro photo cleanly
      const del = await fetch(`${baseUrl}/api/fabrics/${trk.id}/photos`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetId: j1.photoAsset.id }),
      });
      expect(del.status).toBe(200);
      const jDel = await del.json();
      expect(jDel.media.photos.some((p: { id: string }) => p.id === j1.photoAsset.id)).toBe(false);
    });
  });
});
