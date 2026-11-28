import React, { useState, useEffect, lazy, Suspense } from 'react';
import { ClubProvider, useClub } from './context/ClubContext';
import { Navbar } from './components/Navbar';
import { Footer } from './components/Footer';
import { MobileFixedFooter } from './components/MobileFixedFooter';
import { HomePage } from './pages/HomePage';
import { LiveNotificationToast } from './components/LiveNotificationToast';
import { usePWAInstall } from './hooks/usePWAInstall';
import { OfflineInterruptedOverlay } from './components/pwa/OfflineInterruptedOverlay';
import { AppStartupLoader } from './components/AppStartupLoader';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PageFallbackLoader } from './components/PageFallbackLoader';

function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 350));
      return await factory();
    }
  });
}

// Code-split heavy routes to keep initial bundle tiny (<250KB) on low-RAM phones & 3G networks
const FixturesPage = lazyWithRetry(() => import('./pages/FixturesPage').then((m) => ({ default: m.FixturesPage })));
const StandingsPage = lazyWithRetry(() => import('./pages/StandingsPage').then((m) => ({ default: m.StandingsPage })));
const NewsPage = lazyWithRetry(() => import('./pages/NewsPage').then((m) => ({ default: m.NewsPage })));
const MembershipPage = lazyWithRetry(() => import('./pages/MembershipPage').then((m) => ({ default: m.MembershipPage })));
const AboutPage = lazyWithRetry(() => import('./pages/AboutPage').then((m) => ({ default: m.AboutPage })));
const ContactPage = lazyWithRetry(() => import('./pages/ContactPage').then((m) => ({ default: m.ContactPage })));
const AdminPage = lazyWithRetry(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })));
const ShopPage = lazyWithRetry(() => import('./pages/ShopPage').then((m) => ({ default: m.ShopPage })));

// Code-split modals so they only load when requested
const MatchDetailsModal = lazyWithRetry(() => import('./components/MatchDetailsModal').then((m) => ({ default: m.MatchDetailsModal })));
const ArticleModal = lazyWithRetry(() => import('./components/ArticleModal').then((m) => ({ default: m.ArticleModal })));
const ClubDossierModal = lazyWithRetry(() => import('./components/ClubDossierModal').then((m) => ({ default: m.ClubDossierModal })));
const DonationModal = lazyWithRetry(() => import('./components/DonationModal').then((m) => ({ default: m.DonationModal })));
const JerseyCheckoutModal = lazyWithRetry(() => import('./components/JerseyCheckoutModal').then((m) => ({ default: m.JerseyCheckoutModal })));
const AppStoreInstallCard = lazyWithRetry(() => import('./components/pwa/AppStoreInstallCard').then((m) => ({ default: m.default || m.AppStoreInstallCard })));

const MainApp: React.FC = () => {
  const { currentPage, matches, news, isDossierOpen, closeDossier, isDonationModalOpen, isCheckoutModalOpen } = useClub();
  const { isInstalled, isInstallModalOpen, openInstallModal, closeInstallModal } = usePWAInstall();

  // Modals state
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);

  // Free Over-The-Air Update: Confirm update stability upon successful mount in native Capacitor apps
  useEffect(() => {
    const isCapacitorNative =
      typeof window !== 'undefined' &&
      Boolean((window as any).Capacitor?.isNativePlatform?.());
    if (!isCapacitorNative) return;

    const confirmAppReady = async () => {
      try {
        const { CapacitorUpdater } = await import('@capgo/capacitor-updater');
        await CapacitorUpdater.notifyAppReady();
      } catch {
        // Ignored outside native runtime
      }
    };
    confirmAppReady();
  }, []);

  const activeMatch = selectedMatchId ? matches.find((m) => m.id === selectedMatchId) || null : null;
  const activeArticle = selectedArticleId ? news.find((n) => n.id === selectedArticleId) || null : null;

  return (
    <div className="min-h-screen w-full flex flex-col bg-neutral-950 text-neutral-100 selection:bg-red-600 selection:text-white font-sans">
      {/* App Opening Splash Screen with loading icon and translucent backdrop */}
      <AppStartupLoader minDurationMs={1200} />

      {/* Top Navigation */}
      <div className="no-print">
        <Navbar onOpenInstallModal={openInstallModal} isInstalled={isInstalled} />
      </div>

      {/* Floating Live Goal & Standings Notifications */}
      <div className="no-print">
        <LiveNotificationToast />
      </div>

      {/* Graceful Offline Interruption Layer */}
      <div className="no-print">
        <OfflineInterruptedOverlay />
      </div>

      {/* Main Page Body with Suspense Fallback */}
      <main className="flex-1 w-full pb-28 sm:pb-0">
        <Suspense fallback={<PageFallbackLoader />}>
          {currentPage === 'home' && (
            <HomePage
              onOpenMatchModal={(id) => setSelectedMatchId(id)}
              onOpenArticleModal={(id) => setSelectedArticleId(id)}
            />
          )}
          {currentPage === 'fixtures' && (
            <FixturesPage onOpenMatchModal={(id) => setSelectedMatchId(id)} />
          )}
          {currentPage === 'standings' && <StandingsPage />}
          {currentPage === 'news' && (
            <NewsPage onOpenArticleModal={(id) => setSelectedArticleId(id)} />
          )}
          {currentPage === 'membership' && <MembershipPage />}
          {currentPage === 'shop' && <ShopPage />}
          {currentPage === 'about' && <AboutPage />}
          {currentPage === 'contact' && <ContactPage />}
          {currentPage === 'admin' && <AdminPage />}
        </Suspense>
      </main>

      {/* Mobile Fixed Footer */}
      <div className="no-print">
        <MobileFixedFooter />
      </div>

      {/* Footer */}
      <div className="no-print">
        <Footer />
      </div>

      {/* Suspense-guarded Modals */}
      <Suspense fallback={null}>
        {/* App Store Style Download Modal */}
        {isInstallModalOpen && !isInstalled && (
          <AppStoreInstallCard mode="modal" onClose={closeInstallModal} />
        )}

        {/* Dynamic Modals */}
        {activeMatch && (
          <MatchDetailsModal
            match={activeMatch}
            onClose={() => setSelectedMatchId(null)}
          />
        )}
        {activeArticle && (
          <ArticleModal
            article={activeArticle}
            onClose={() => setSelectedArticleId(null)}
          />
        )}
        {isDossierOpen && (
          <ClubDossierModal
            isOpen={isDossierOpen}
            onClose={closeDossier}
          />
        )}
        {isDonationModalOpen && <DonationModal />}
        {isCheckoutModalOpen && <JerseyCheckoutModal />}
      </Suspense>
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <ClubProvider>
        <MainApp />
      </ClubProvider>
    </ErrorBoundary>
  );
}
