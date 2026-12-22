import { lazy, Suspense, useEffect, useState } from 'react';
import { RoomEstimator } from './components/estimator/RoomEstimator.tsx';
import { AtelierShell } from './components/layout/AtelierShell.tsx';
import { StkPushDrawer } from './components/mpesa/StkPushDrawer.tsx';
import { CollectionGrid, type EnrichedFabric } from './components/storefront/CollectionGrid.tsx';
import { DayNightHeroSlider } from './components/storefront/DayNightHeroSlider.tsx';
import { NairobiLookbook } from './components/storefront/NairobiLookbook.tsx';
import { PackageStrip, type ApartmentPackagePreset } from './components/storefront/PackageStrip.tsx';
import type { ShopPricingRules, WindowSpecInput } from './lib/curtain-math.ts';
import type { InstallationGalleryItem, InstallationHotspot, MpesaPurpose, SourceChannel } from './lib/db/types.ts';
import { captureUtmSource, useAtelierRouter } from './lib/router.ts';

const AdminCockpit = lazy(() => import('./components/admin/AdminCockpit.tsx').then((m) => ({ default: m.AdminCockpit })));
const StaffDeskView = lazy(() => import('./components/staff/StaffDeskView.tsx').then((m) => ({ default: m.StaffDeskView })));
const StaffAuthGate = lazy(() => import('./components/auth/StaffAuthGate.tsx').then((m) => ({ default: m.StaffAuthGate })));
const ExecutiveVaultPage = lazy(() =>
  import('./components/executive/ExecutiveVaultPage.tsx').then((m) => ({ default: m.ExecutiveVaultPage }))
);
const FundiWorkbench = lazy(() =>
  import('./components/fundi/FundiWorkbench.tsx').then((m) => ({ default: m.FundiWorkbench }))
);
const OrderTrackerPage = lazy(() =>
  import('./components/tracker/OrderTrackerPage.tsx').then((m) => ({ default: m.OrderTrackerPage }))
);
const WholesalePortal = lazy(() =>
  import('./components/wholesale/WholesalePortal.tsx').then((m) => ({ default: m.WholesalePortal }))
);
const TermsPrivacyPage = lazy(() =>
  import('./components/legal/TermsPrivacyPage.tsx').then((m) => ({ default: m.TermsPrivacyPage }))
);
const ProductionSetupGuidePage = lazy(() =>
  import('./components/guide/ProductionSetupGuidePage.tsx').then((m) => ({ default: m.ProductionSetupGuidePage }))
);

interface PublicFeatureFlags {
  enableDarajaStk: boolean;
  enableStaffDesk: boolean;
  enableWholesaleCredit: boolean;
  enableFundiWorkbench: boolean;
}

const DEFAULT_PUBLIC_FLAGS: PublicFeatureFlags = {
  enableDarajaStk: false,
  enableStaffDesk: false,
  enableWholesaleCredit: false,
  enableFundiWorkbench: false,
};

function ModuleDisabledNotice({ title, message, onBack }: { title: string; message: string; onBack: () => void }) {
  return (
    <div className="max-w-lg mx-auto px-4 py-16">
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 text-center space-y-4">
        <h1 className="font-serif-editorial text-3xl font-semibold text-[var(--ink-primary)]">{title}</h1>
        <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">{message}</p>
        <button
          type="button"
          onClick={onBack}
          className="px-5 py-2.5 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] cursor-pointer"
        >
          Back to Storefront
        </button>
      </div>
    </div>
  );
}

function OwnerVaultGate({ onExitHome, children }: { onExitHome: () => void; children: React.ReactNode }) {
  const [checking, setChecking] = useState(true);
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    import('./lib/firebase.ts')
      .then(({ authFetch }) => authFetch('/api/admin/overview'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        setEnabled(Boolean(data?.shop?.featureFlags?.enableExecutiveVault));
      })
      .catch(() => {
        if (active) setEnabled(false);
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (checking) {
    return <RouteSkeleton />;
  }
  if (!enabled) {
    return (
      <ModuleDisabledNotice
        title="Module Not Enabled"
        message="This optional owner module is turned off. You can keep it off for a simpler shop setup or enable Executive Vault in Simple Settings."
        onBack={onExitHome}
      />
    );
  }
  return <>{children}</>;
}

function RouteSkeleton() {
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-12 space-y-5" aria-busy="true" aria-label="Loading workspace">
      <div className="h-8 w-56 rounded-lg bg-[var(--bg-linen)] animate-pulse" />
      <div className="h-28 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="h-44 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
        <div className="h-44 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
        <div className="h-44 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
      </div>
    </div>
  );
}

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
  const [mpesaShortcode, setMpesaShortcode] = useState('522533');
  const [visitFeeKes, setVisitFeeKes] = useState(1000);
  const [publicFlags, setPublicFlags] = useState<PublicFeatureFlags>(DEFAULT_PUBLIC_FLAGS);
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
        if (d.shop?.mpesaShortcode) setMpesaShortcode(d.shop.mpesaShortcode);
        if (typeof d.shop?.visitFeeKes === 'number') setVisitFeeKes(d.shop.visitFeeKes);
        if (d.featureFlags) {
          setPublicFlags({
            enableDarajaStk: Boolean(d.featureFlags.enableDarajaStk),
            enableStaffDesk: Boolean(d.featureFlags.enableStaffDesk),
            enableWholesaleCredit: Boolean(d.featureFlags.enableWholesaleCredit),
            enableFundiWorkbench: Boolean(d.featureFlags.enableFundiWorkbench),
          });
        }
      })
      .finally(() => setLoadingStore(false));
  };

  useEffect(() => {
    setUtmSource(captureUtmSource());
    refreshStorefront();
  }, []);

  useEffect(() => {
    if (route.page === 'home' || route.page === 'staff' || route.page === 'fundi' || route.page === 'wholesale') {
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
                amountKes: visitFeeKes,
                purpose: 'visit_fee',
              });
              setStkOpen(true);
            }}
          />
          <NairobiLookbook items={gallery} onLoadHotspotLook={handleLoadHotspotLook} />
        </>
      )}

      <Suspense fallback={<RouteSkeleton />}>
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

        {route.page === 'wholesale' && (
          <WholesalePortal
            enableWholesaleCredit={publicFlags.enableWholesaleCredit}
            onNavigateTrack={(token) => navigate(`/track/${token}`)}
          />
        )}

        {route.page === 'admin' && (
          <StaffAuthGate
            title="Shop Owner Sign In"
            subtitle="Sign in with the owner Google account to manage orders, fabrics, prices, and shop settings."
            allowedRoles={['owner']}
          >
            {({ signOut }) => (
              <AdminCockpit
                heroImageUrl={heroImageUrl ?? undefined}
                gallery={gallery}
                onSignOut={signOut}
                onNavigateTrack={(token) => navigate(`/track/${token}`)}
                onCatalogUpdated={refreshStorefront}
              />
            )}
          </StaffAuthGate>
        )}

        {route.page === 'executive' && (
          <StaffAuthGate
            title="Executive Vault Sign In"
            subtitle="Owner Google sign-in is required to access the Executive Vault."
            allowedRoles={['owner']}
          >
            {() => (
              <OwnerVaultGate onExitHome={() => navigate('/')}>
                <ExecutiveVaultPage onExitHome={() => navigate('/')} />
              </OwnerVaultGate>
            )}
          </StaffAuthGate>
        )}

        {route.page === 'staff' && (
          <StaffAuthGate
            title="Staff Follow-Up Desk"
            subtitle="Sign in with an approved staff Google account to follow up customer inquiries."
            allowedRoles={['owner', 'staff']}
          >
            {({ signOut }) => (
              <StaffDeskView
                enabled={publicFlags.enableStaffDesk}
                onSignOut={signOut}
                onNavigateHome={() => navigate('/')}
              />
            )}
          </StaffAuthGate>
        )}

        {route.page === 'fundi' &&
          (!publicFlags.enableFundiWorkbench ? (
            <ModuleDisabledNotice
              title="Module Not Enabled"
              message="The Fundi QR Tailoring workbench is turned off for this shop. Turn it on in Simple Settings when you are ready to track floor tickets."
              onBack={() => navigate('/')}
            />
          ) : (
            <StaffAuthGate
              title="Fundi Floor Workbench"
              subtitle="Sign in with your team Google account to view QR cut-sheets and upload tailoring proof photos."
              allowedRoles={['owner', 'staff', 'fundi']}
            >
              {() => <FundiWorkbench ticketId={route.ticketId} onNavigate={(to) => navigate(to)} />}
            </StaffAuthGate>
          ))}

        {route.page === 'terms' && <TermsPrivacyPage onBack={() => navigate('/')} />}

        {route.page === 'setup-guide' && (
          <StaffAuthGate
            title="Owner Setup Guide"
            subtitle="Owner Google sign-in is required to view the setup guide."
            allowedRoles={['owner']}
          >
            {() => (
              <OwnerVaultGate onExitHome={() => navigate('/')}>
                <ProductionSetupGuidePage onExitHome={() => navigate('/')} />
              </OwnerVaultGate>
            )}
          </StaffAuthGate>
        )}
      </Suspense>

      <StkPushDrawer
        open={stkOpen}
        onClose={() => setStkOpen(false)}
        onNavigateTrack={(token) => navigate(`/track/${token}`)}
        enableDarajaStk={publicFlags.enableDarajaStk}
        mpesaShortcode={mpesaShortcode}
        initialData={stkData}
      />
    </AtelierShell>
  );
}
