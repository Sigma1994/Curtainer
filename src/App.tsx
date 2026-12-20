import { useEffect, useState } from 'react';
import { AdminCockpit } from './components/admin/AdminCockpit.tsx';
import { StaffAuthGate } from './components/auth/StaffAuthGate.tsx';
import { ExecutiveVaultPage } from './components/executive/ExecutiveVaultPage.tsx';
import { RoomEstimator } from './components/estimator/RoomEstimator.tsx';
import { FundiWorkbench } from './components/fundi/FundiWorkbench.tsx';
import { AtelierShell } from './components/layout/AtelierShell.tsx';
import { ProductionSetupGuidePage } from './components/guide/ProductionSetupGuidePage.tsx';
import { TermsPrivacyPage } from './components/legal/TermsPrivacyPage.tsx';
import { StkPushDrawer } from './components/mpesa/StkPushDrawer.tsx';
import { CollectionGrid, type EnrichedFabric } from './components/storefront/CollectionGrid.tsx';
import { DayNightHeroSlider } from './components/storefront/DayNightHeroSlider.tsx';
import { NairobiLookbook } from './components/storefront/NairobiLookbook.tsx';
import { PackageStrip, type ApartmentPackagePreset } from './components/storefront/PackageStrip.tsx';
import { OrderTrackerPage } from './components/tracker/OrderTrackerPage.tsx';
import { WholesalePortal } from './components/wholesale/WholesalePortal.tsx';
import type { ShopPricingRules, WindowSpecInput } from './lib/curtain-math.ts';
import type { InstallationGalleryItem, InstallationHotspot, MpesaPurpose, SourceChannel } from './lib/db/types.ts';
import { captureUtmSource, useAtelierRouter } from './lib/router.ts';

const DEFAULT_RULES: ShopPricingRules = {
  sheerPricePerM: 750,
  blackoutLiningPerM: 650,
  tailoringPerM: 350,
  doubleRodPerM: 1200,
  ceilingTrackPerM: 1400,
  motorizedRailPerM: 8500,
  installationBaseKes: 0,
};

export default function App() {
  const { route, navigate } = useAtelierRouter();
  const [utmSource, setUtmSource] = useState<SourceChannel>('direct');
  const [fabrics, setFabrics] = useState<EnrichedFabric[]>([]);
  const [gallery, setGallery] = useState<InstallationGalleryItem[]>([]);
  const [heroImageUrl, setHeroImageUrl] = useState<string | null>(null);
  const [pricingRules, setPricingRules] = useState<ShopPricingRules>(DEFAULT_RULES);
  const [loadingStore, setLoadingStore] = useState(true);
  const [selectedPkgId, setSelectedPkgId] = useState<string | null>(null);
  const [undecidedCountSignal, setUndecidedCountSignal] = useState(0);
  const [activeWindowIdx, setActiveWindowIdx] = useState(0);
  const [windows, setWindows] = useState<WindowSpecInput[]>([
    {
      id: 'win-init-1',
      label: 'Living Room Sliding Door',
      fabricId: 'fab-trk-104',
      fabricSku: 'TRK-104',
      rollWidthCm: 280,
      retailPriceKes: 1850,
      widthCm: 300,
      heightCm: 240,
      fullness: 2.5,
      pleatStyle: 'ripple_wave',
      hardwareType: 'ceiling_track',
      includeSheer: true,
      includeBlackoutLining: false,
    },
    {
      id: 'win-init-2',
      label: 'Master Bedroom Bay',
      fabricId: 'fab-blk-201',
      fabricSku: 'BLK-201',
      rollWidthCm: 280,
      retailPriceKes: 1950,
      widthCm: 200,
      heightCm: 240,
      fullness: 2.0,
      pleatStyle: 'eyelet',
      hardwareType: 'double_rod',
      includeSheer: true,
      includeBlackoutLining: false,
    },
  ]);

  const [stkOpen, setStkOpen] = useState(false);
  const [stkData, setStkData] = useState<{
    leadId?: string;
    leadCode?: string;
    orderId?: string;
    phone: string;
    customerName: string;
    estate: string;
    amountKes: number;
    purpose: MpesaPurpose;
  }>({
    phone: '0712345678',
    customerName: 'Nairobi Client',
    estate: 'Kilimani',
    amountKes: 1000,
    purpose: 'visit_fee',
  });

  const refreshStorefront = () => {
    fetch('/api/storefront')
      .then((r) => r.json())
      .then((d) => {
        if (d.fabrics) setFabrics(d.fabrics);
        if (d.gallery) setGallery(d.gallery);
        if ('heroImageUrl' in d) setHeroImageUrl(d.heroImageUrl ?? null);
        if (d.shop?.pricingRules) setPricingRules(d.shop.pricingRules);
      })
      .finally(() => setLoadingStore(false));
  };

  useEffect(() => {
    setUtmSource(captureUtmSource());
    refreshStorefront();
  }, []);

  useEffect(() => {
    if (route.page === 'home') {
      refreshStorefront();
    }
  }, [route.page]);

  const handleSelectPackage = (pkg: ApartmentPackagePreset) => {
    setSelectedPkgId(pkg.id);
    const mapped: WindowSpecInput[] = pkg.windows.map((pw, idx) => {
      const fab = fabrics.find((f) => f.sku === pw.preferredSku) ?? fabrics[0];
      return {
        id: `pkg-${pkg.id}-${idx}`,
        label: pw.label,
        fabricId: fab?.id ?? 'fab-trk-104',
        fabricSku: fab?.sku ?? pw.preferredSku,
        rollWidthCm: fab?.rollWidthCm ?? 280,
        retailPriceKes: fab?.retailPriceKes ?? 1850,
        widthCm: pw.widthCm,
        heightCm: pw.heightCm,
        fullness: pw.fullness,
        pleatStyle: pw.pleatStyle,
        hardwareType: pw.hardwareType,
        includeSheer: pw.includeSheer,
        includeBlackoutLining: pw.includeBlackoutLining,
      };
    });
    setWindows(mapped);
    setActiveWindowIdx(0);
    document.getElementById('estimator')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSelectFabricForQuote = (fabric: EnrichedFabric) => {
    setWindows((prev) =>
      prev.map((w, idx) =>
        idx === activeWindowIdx
          ? {
              ...w,
              fabricId: fabric.id,
              fabricSku: fabric.sku,
              rollWidthCm: fabric.rollWidthCm,
              retailPriceKes: fabric.retailPriceKes,
            }
          : w
      )
    );
    document.getElementById('estimator')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleLoadHotspotLook = (hotspot: InstallationHotspot) => {
    const fab = fabrics.find((f) => f.id === hotspot.fabricId || f.sku === hotspot.fabricSku) ?? fabrics[0];
    if (!fab) return;
    setWindows((prev) =>
      prev.map((w, idx) =>
        idx === activeWindowIdx
          ? {
              ...w,
              fabricId: fab.id,
              fabricSku: fab.sku,
              rollWidthCm: fab.rollWidthCm,
              retailPriceKes: fab.retailPriceKes,
              fullness: hotspot.fullness,
              pleatStyle: hotspot.pleatStyle,
              includeSheer: hotspot.includeSheer,
            }
          : w
      )
    );
    document.getElementById('estimator')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <AtelierShell route={route} navigate={navigate} onOpenTradeGate={() => navigate('/wholesale')}>
      {route.page === 'home' && (
        <>
          <DayNightHeroSlider
            heroImageUrl={heroImageUrl ?? undefined}
            onStartEstimator={() =>
              document.getElementById('estimator')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
            onSeeHomes={() =>
              document.getElementById('nairobi-homes')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
            onBrowseCollection={() =>
              document.getElementById('collection')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
            onSelectPackages={() =>
              document.getElementById('packages')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
          />
          <PackageStrip
            selectedId={selectedPkgId}
            onSelectPackage={handleSelectPackage}
            onBookUndecidedCount={() => setUndecidedCountSignal((n) => n + 1)}
          />
          <CollectionGrid
            fabrics={fabrics}
            loading={loadingStore}
            selectedFabricId={windows[activeWindowIdx]?.fabricId}
            onSelectForQuote={handleSelectFabricForQuote}
          />
          <RoomEstimator
            fabrics={fabrics}
            pricingRules={pricingRules}
            windows={windows}
            setWindows={setWindows}
            activeWindowIdx={activeWindowIdx}
            setActiveWindowIdx={setActiveWindowIdx}
            utmSource={utmSource}
            undecidedCountSignal={undecidedCountSignal}
            onOpenStkBooking={(leadData) => {
              setStkData({
                leadId: leadData.leadId,
                leadCode: leadData.leadCode,
                phone: leadData.phone,
                customerName: leadData.customerName,
                estate: leadData.estate,
                amountKes: 1000,
                purpose: 'visit_fee',
              });
              setStkOpen(true);
            }}
          />
          <NairobiLookbook items={gallery} onLoadHotspotLook={handleLoadHotspotLook} />
        </>
      )}

      {route.page === 'track' && (
        <OrderTrackerPage
          token={route.token}
          onNavigate={(to) => navigate(to)}
          onOpenPayBalance={(order, balanceKes) => {
            setStkData({
              orderId: order.id,
              leadCode: order.orderCode,
              phone: order.customerPhone,
              customerName: order.customerName,
              estate: order.estateOrTown,
              amountKes: balanceKes,
              purpose: 'balance',
            });
            setStkOpen(true);
          }}
        />
      )}

      {route.page === 'wholesale' && <WholesalePortal onNavigateTrack={(token) => navigate(`/track/${token}`)} />}

      {route.page === 'admin' && (
        <StaffAuthGate
          title="Owner Cockpit Sign In"
          subtitle="Sign in with your authorized Google account to manage leads, M-Pesa deposits, real photos, and orders."
          allowedRoles={['owner', 'staff']}
        >
          {({ signOut }) => (
            <AdminCockpit
              mode="owner"
              heroImageUrl={heroImageUrl ?? undefined}
              gallery={gallery}
              onSignOut={signOut}
              onNavigateTrack={(token) => navigate(`/track/${token}`)}
              onCatalogUpdated={refreshStorefront}
            />
          )}
        </StaffAuthGate>
      )}

      {route.page === 'executive' && <ExecutiveVaultPage onExitHome={() => navigate('/')} />}

      {route.page === 'staff' && (
        <StaffAuthGate
          title="Salesman SLA Desk"
          subtitle="Sign in with your authorized staff Google account to claim leads and update orders."
          allowedRoles={['owner', 'staff']}
        >
          {({ signOut }) => (
            <AdminCockpit
              mode="staff"
              heroImageUrl={heroImageUrl ?? undefined}
              gallery={gallery}
              onSignOut={signOut}
              onNavigateTrack={(token) => navigate(`/track/${token}`)}
              onCatalogUpdated={refreshStorefront}
            />
          )}
        </StaffAuthGate>
      )}

      {route.page === 'fundi' && (
        <StaffAuthGate
          title="Fundi Floor Workbench"
          subtitle="Sign in with your team Google account to view QR cut-sheets and upload tailoring proof photos."
          allowedRoles={['owner', 'staff', 'fundi']}
        >
          {() => <FundiWorkbench ticketId={route.ticketId} onNavigate={(to) => navigate(to)} />}
        </StaffAuthGate>
      )}

      {route.page === 'terms' && <TermsPrivacyPage onBack={() => navigate('/')} />}

      {route.page === 'setup-guide' && <ProductionSetupGuidePage onExitHome={() => navigate('/')} />}

      <StkPushDrawer
        open={stkOpen}
        onClose={() => setStkOpen(false)}
        onNavigateTrack={(token) => navigate(`/track/${token}`)}
        initialData={stkData}
      />
    </AtelierShell>
  );
}
