/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, lazy, useEffect, useState } from 'react';
import { ScreenId } from './types';
import { LanguageProvider, useLanguage } from './context/LanguageContext';
import { PermissionsProvider, usePermissions } from './context/PermissionsContext';
import { Header } from './components/common/Header';
import { Sidebar } from './components/common/Sidebar';
import { LoginModal } from './components/auth/LoginModal';
import { LegalModal, LegalTab } from './components/common/LegalModal';
import { autoReportService } from './lib/autoReportService';
import { cloudSyncService } from './lib/cloudSyncService';

// Code-split screen chunks for fast initial page loads
const DashboardScreen = lazy(() =>
  import('./components/screens/DashboardScreen').then((m) => ({ default: m.DashboardScreen }))
);
const PosBillingScreen = lazy(() =>
  import('./components/screens/PosBillingScreen').then((m) => ({ default: m.PosBillingScreen }))
);
const DueLedgerScreen = lazy(() =>
  import('./components/screens/DueLedgerScreen').then((m) => ({ default: m.DueLedgerScreen }))
);
const InventoryScreen = lazy(() =>
  import('./components/screens/InventoryScreen').then((m) => ({ default: m.InventoryScreen }))
);
const AccountingReportsScreen = lazy(() =>
  import('./components/screens/AccountingReportsScreen').then((m) => ({
    default: m.AccountingReportsScreen,
  }))
);
const StaffPermissionsScreen = lazy(() =>
  import('./components/screens/StaffPermissionsScreen').then((m) => ({
    default: m.StaffPermissionsScreen,
  }))
);
const BackupResetScreen = lazy(() =>
  import('./components/screens/BackupResetScreen').then((m) => ({ default: m.BackupResetScreen }))
);
const SuperAdminStoresScreen = lazy(() =>
  import('./components/screens/SuperAdminStoresScreen').then((m) => ({
    default: m.SuperAdminStoresScreen,
  }))
);

const ScreenLoader: React.FC = () => (
  <div className="flex items-center justify-center min-h-[50vh]">
    <div className="flex flex-col items-center gap-3 text-slate-400">
      <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
      <span className="text-xs font-medium">লোড হচ্ছে...</span>
    </div>
  </div>
);

const MainLayout: React.FC = () => {
  const { currentUser } = usePermissions();
  const { language } = useLanguage();
  const [currentScreen, setCurrentScreen] = useState<ScreenId>('dashboard');
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [legalModal, setLegalModal] = useState<{ open: boolean; tab: LegalTab }>({
    open: false,
    tab: 'privacy',
  });

  // Dynamically sync canonical URL and og:url for SEO
  useEffect(() => {
    const canonicalHref = window.location.origin + window.location.pathname;
    const canonicalEl = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (canonicalEl) {
      canonicalEl.href = canonicalHref;
    }
    let ogUrl = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
    if (!ogUrl) {
      ogUrl = document.createElement('meta');
      ogUrl.setAttribute('property', 'og:url');
      document.head.appendChild(ogUrl);
    }
    ogUrl.content = canonicalHref;
  }, []);

  // Retry pending snapshot syncs (15 min) and live bill/due outbox (5 min) on app open & window "online"
  useEffect(() => {
    if (!currentUser) return;

    // Ensure legacy snapshots without syncStatus are silently marked "synced" first
    autoReportService.getSnapshots();

    const runSnapshotRetry = () => {
      void cloudSyncService.retryPendingSnapshots();
    };
    const runLiveQueueRetry = () => {
      void cloudSyncService.flushLiveQueue();
    };
    const handleOnline = () => {
      runSnapshotRetry();
      runLiveQueueRetry();
    };

    runSnapshotRetry();
    runLiveQueueRetry();
    window.addEventListener('online', handleOnline);
    const snapshotIntervalId = window.setInterval(runSnapshotRetry, 15 * 60 * 1000);
    const liveQueueIntervalId = window.setInterval(runLiveQueueRetry, 5 * 60 * 1000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.clearInterval(snapshotIntervalId);
      window.clearInterval(liveQueueIntervalId);
    };
  }, [currentUser]);

  const handleSelectScreen = (screen: ScreenId) => {
    setCurrentScreen(screen);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openLegal = (tab: LegalTab) => setLegalModal({ open: true, tab });

  const renderScreen = () => {
    switch (currentScreen) {
      case 'dashboard':
        return <DashboardScreen onNavigate={handleSelectScreen} />;
      case 'billing':
        return <PosBillingScreen />;
      case 'due_ledger':
        return <DueLedgerScreen />;
      case 'inventory':
        return <InventoryScreen />;
      case 'accounting':
        return <AccountingReportsScreen />;
      case 'staff_permissions':
        return <StaffPermissionsScreen />;
      case 'backup_reset':
        return <BackupResetScreen />;
      case 'super_admin_stores':
        return <SuperAdminStoresScreen onNavigate={handleSelectScreen} />;
      default:
        return <DashboardScreen onNavigate={handleSelectScreen} />;
    }
  };

  if (!currentUser) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center justify-center font-sans">
        <LoginModal onOpenLegal={openLegal} />
        <LegalModal
          isOpen={legalModal.open}
          initialTab={legalModal.tab}
          onClose={() => setLegalModal((prev) => ({ ...prev, open: false }))}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-emerald-500 selection:text-slate-950">
      {/* Main Shell */}
      <div className="flex flex-1 relative">
        {/* Sidebar */}
        <Sidebar
          currentScreen={currentScreen}
          onSelectScreen={handleSelectScreen}
          isOpenMobile={isMobileMenuOpen}
          onCloseMobile={() => setIsMobileMenuOpen(false)}
        />

        {/* Content Wrapper */}
        <div className="flex-1 flex flex-col min-w-0 min-h-screen">
          {/* Header */}
          <Header onMobileMenuToggle={() => setIsMobileMenuOpen((prev) => !prev)} />

          {/* Main Viewport Container */}
          <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
            <Suspense fallback={<ScreenLoader />}>{renderScreen()}</Suspense>
          </main>

          {/* Compact Legal Footer */}
          <footer className="no-print border-t border-slate-900 bg-slate-950/80 px-4 sm:px-6 lg:px-8 py-3">
            <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <span>© {new Date().getFullYear()} Thai Glass POS</span>
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => openLegal('privacy')}
                  className="hover:text-emerald-400 transition"
                >
                  {language === 'bn' ? 'গোপনীয়তা নীতি' : 'Privacy Policy'}
                </button>
                <button
                  type="button"
                  onClick={() => openLegal('terms')}
                  className="hover:text-emerald-400 transition"
                >
                  {language === 'bn' ? 'ব্যবহারের শর্তাবলী' : 'Terms of Service'}
                </button>
              </div>
            </div>
          </footer>
        </div>
      </div>

      <LegalModal
        isOpen={legalModal.open}
        initialTab={legalModal.tab}
        onClose={() => setLegalModal((prev) => ({ ...prev, open: false }))}
      />
    </div>
  );
};

export default function App() {
  return (
    <LanguageProvider>
      <PermissionsProvider>
        <MainLayout />
      </PermissionsProvider>
    </LanguageProvider>
  );
}
