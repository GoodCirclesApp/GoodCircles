import React, { useState, useEffect, useRef, Suspense } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { PurchaseImpactAnimation } from './components/PurchaseImpactAnimation';
import { NonprofitThankYouModal, getNextMilestone } from './components/NonprofitThankYouModal';
import { MarketplaceView } from './views/MarketplaceView';
import { CartDrawer } from './components/CartDrawer';
import { ProductDetailModal } from './components/ProductDetailModal';
import { BrandLogo } from './components/BrandAssets';
import { ActivityTicker } from './components/CommunityActivityFeed';
import { useGoodCirclesStore } from './hooks/useGoodCirclesStore';
import { Nonprofit, Order, Review } from './types';
import { canViewAs, FALLBACK_VIEW } from './viewAccess';
import { WishlistDrawer } from './components/WishlistDrawer';
import { PersonalShopper } from './components/PersonalShopper';
import { AuthSystem } from './components/AuthSystem';
import type { SignupRole } from './components/SignupFlow';
import { marketplaceService } from './services/marketplaceService';
import { authService } from './services/authService';
import { neighborService } from './services/neighborService';
import ErrorBoundary from './components/ErrorBoundary';
import { registerToastHandler } from './hooks/toast';
import { LegalPages, LegalDoc } from './components/LegalPages';
import { EmailVerificationLanding } from './components/EmailVerificationLanding';
import { EmailConfirmationBanner } from './components/EmailConfirmationBanner';

// --- Lazy-loaded views (code-split per route for faster mobile loads) ---
/**
 * Lazy-load a view in a way that survives a deploy.
 *
 * Vite emits content-hashed chunk filenames. A deploy replaces them, so a
 * browser still holding the OLD index.html asks for a chunk that no longer
 * exists: the dynamic import rejects with "Failed to fetch dynamically imported
 * module" and the error boundary shows a crash screen. Anyone with the app open
 * when a deploy lands hits this the moment they navigate to a lazy route — and
 * during launch week, deploying while people are using the site is normal.
 *
 * Found by opening the admin portal in a tab that had been sitting through
 * several deploys, which is exactly what a real user's tab does.
 *
 * On a chunk-load failure, reload once: the fresh index.html points at the new
 * filenames. The sessionStorage guard means a chunk that is genuinely missing
 * surfaces the real error instead of reloading in a loop, and it is cleared on
 * any successful load so a later deploy can reload again.
 */
const CHUNK_RELOAD_KEY = 'gc_chunk_reload';

function lazyView<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
) {
  return React.lazy(() =>
    factory()
      .then((mod) => {
        try { sessionStorage.removeItem(CHUNK_RELOAD_KEY); } catch { /* private mode */ }
        return mod;
      })
      .catch((err) => {
        let alreadyTried = true;
        try {
          alreadyTried = !!sessionStorage.getItem(CHUNK_RELOAD_KEY);
          if (!alreadyTried) sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
        } catch { /* storage unavailable — fall through to the error */ }

        if (!alreadyTried) {
          window.location.reload();
          // The reload replaces the page, so this promise intentionally never settles.
          return new Promise<{ default: T }>(() => {});
        }
        throw err;
      }),
  );
}

const TimelineView = lazyView(() => import('./views/TimelineView').then(m => ({ default: m.TimelineView })));
const CommunityNeedsView = lazyView(() => import('./views/CommunityNeedsView').then(m => ({ default: m.CommunityNeedsView })));
const PublicLedgerView = lazyView(() => import('./views/PublicLedgerView').then(m => ({ default: m.PublicLedgerView })));
const GovernanceView = lazyView(() => import('./views/GovernanceView').then(m => ({ default: m.GovernanceView })));
const MerchantScheduleView = lazyView(() => import('./views/MerchantScheduleView').then(m => ({ default: m.MerchantScheduleView })));
const ProfileView = lazyView(() => import('./views/ProfileView').then(m => ({ default: m.ProfileView })));
const NonprofitSelectionView = lazyView(() => import('./views/NonprofitSelectionView').then(m => ({ default: m.NonprofitSelectionView })));
const OrderHistoryView = lazyView(() => import('./views/OrderHistoryView').then(m => ({ default: m.OrderHistoryView })));
const ImpactDashboardView = lazyView(() => import('./views/ImpactDashboardView').then(m => ({ default: m.ImpactDashboardView })));
const CommunityInitiativesView = lazyView(() => import('./views/CommunityInitiativesView').then(m => ({ default: m.CommunityInitiativesView })));
const MerchantPortalView = lazyView(() => import('./views/MerchantPortalView').then(m => ({ default: m.MerchantPortalView })));
const NonprofitPortalView = lazyView(() => import('./views/NonprofitPortalView').then(m => ({ default: m.NonprofitPortalView })));
const AdminPortalView = lazyView(() => import('./views/AdminPortalView').then(m => ({ default: m.AdminPortalView })));
const ImpactMapView = lazyView(() => import('./views/ImpactMapView').then(m => ({ default: m.ImpactMapView })));
const ImpactLeaderboard = lazyView(() => import('./components/ImpactLeaderboard').then(m => ({ default: m.ImpactLeaderboard })));
const FAQSection = lazyView(() => import('./components/FAQSection').then(m => ({ default: m.FAQSection })));
const NonprofitPortal = lazyView(() => import('./components/NonprofitPortal').then(m => ({ default: m.NonprofitPortal })));
const AccountingHub = lazyView(() => import('./components/AccountingHub').then(m => ({ default: m.AccountingHub })));
const PublicImpactDashboard = lazyView(() => import('./components/PublicImpactDashboard').then(m => ({ default: m.PublicImpactDashboard })));
const MerchantLandingPage = lazyView(() => import('./components/MerchantLandingPage').then(m => ({ default: m.MerchantLandingPage })));
const NeighborLandingPage = lazyView(() => import('./components/RoleLandingPages').then(m => ({ default: m.NeighborLandingPage })));
const NonprofitLandingPage = lazyView(() => import('./components/RoleLandingPages').then(m => ({ default: m.NonprofitLandingPage })));
const CdfiLandingPage = lazyView(() => import('./components/RoleLandingPages').then(m => ({ default: m.CdfiLandingPage })));
const MunicipalLandingPage = lazyView(() => import('./components/RoleLandingPages').then(m => ({ default: m.MunicipalLandingPage })));
const AccountingDashboard = lazyView(() => import('./components/AccountingDashboard').then(m => ({ default: m.AccountingDashboard })));
const NettingDashboard = lazyView(() => import('./components/NettingDashboard').then(m => ({ default: m.NettingDashboard })));
const AdminNetting = lazyView(() => import('./components/AdminNetting').then(m => ({ default: m.AdminNetting })));
const AdminReconciliation = lazyView(() => import('./components/AdminReconciliation').then(m => ({ default: m.AdminReconciliation })));
const CoopDashboard = lazyView(() => import('./components/CoopDashboard').then(m => ({ default: m.CoopDashboard })));
const AdminCoopActivation = lazyView(() => import('./components/AdminCoopActivation').then(m => ({ default: m.AdminCoopActivation })));
const DataCoopDashboard = lazyView(() => import('./components/DataCoopDashboard').then(m => ({ default: m.DataCoopDashboard })));
const AdminDataCoopDashboard = lazyView(() => import('./components/AdminDataCoopDashboard').then(m => ({ default: m.AdminDataCoopDashboard })));
const CreditDashboard = lazyView(() => import('./components/CreditDashboard').then(m => ({ default: m.CreditDashboard })));
const ReferralDashboard = lazyView(() => import('./components/ReferralDashboard').then(m => ({ default: m.ReferralDashboard })));
const CDFIDashboard = lazyView(() => import('./components/CDFIDashboard').then(m => ({ default: m.CDFIDashboard })));
const BenefitsView = lazyView(() => import('./components/BenefitsView').then(m => ({ default: m.BenefitsView })));
const SupplyChainView = lazyView(() => import('./components/SupplyChainView').then(m => ({ default: m.SupplyChainView })));
const MerchantIncentivesView = lazyView(() => import('./components/MerchantIncentivesView').then(m => ({ default: m.MerchantIncentivesView })));
const TaxCenter = lazyView(() => import('./components/TaxCenter').then(m => ({ default: m.TaxCenter })));
const AdminImpactView = lazyView(() => import('./components/AdminImpactView').then(m => ({ default: m.AdminImpactView })));
const MunicipalPartnerPortal = lazyView(() => import('./components/MunicipalPartnerPortal').then(m => ({ default: m.MunicipalPartnerPortal })));
const CatalogUploadView = lazyView(() => import('./views/CatalogUploadView').then(m => ({ default: m.CatalogUploadView })));

/**
 * Reset links arrive as /reset-password?token=… and the SPA reads nothing else
 * from the URL, so the token is picked up once at load and handed to
 * AuthSystem. Read here rather than in a hook because it cannot change without
 * a navigation, and a navigation reloads the app.
 */
const RESET_TOKEN_FROM_URL: string | null = (() => {
  if (typeof window === 'undefined') return null;
  try {
    const token = new URLSearchParams(window.location.search).get('token');
    return window.location.pathname.startsWith('/reset-password') && token ? token : null;
  } catch {
    return null;
  }
})();

/**
 * Confirmation links arrive as /verify-email?token=… . Read alongside the reset
 * token for the same reason: the SPA reads nothing else from the URL.
 */
const VERIFY_TOKEN_FROM_URL: string | null = (() => {
  if (typeof window === 'undefined') return null;
  try {
    const token = new URLSearchParams(window.location.search).get('token');
    return window.location.pathname.startsWith('/verify-email') && token ? token : null;
  } catch {
    return null;
  }
})();

/**
 * Founding invite links arrive as /?invite=CODE from the waitlist early-access
 * email. Until this existed the code travelled no further than the email: the
 * client never sent inviteCode on register, so the whole waitlist-to-founding-
 * status path worked only on the server's redemption side and never fired.
 */
const INVITE_CODE_FROM_URL: string | null = (() => {
  if (typeof window === 'undefined') return null;
  try {
    const code = new URLSearchParams(window.location.search).get('invite');
    return code && code.trim() ? code.trim() : null;
  } catch {
    return null;
  }
})();

const App: React.FC = () => {
  const store = useGoodCirclesStore();
  const [verifyToken, setVerifyToken] = useState<string | null>(VERIFY_TOKEN_FROM_URL);
  const [nonprofits, setNonprofits] = useState<Nonprofit[]>([]);
  const [realNonprofits, setRealNonprofits] = useState<any[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [wishlistIds, setWishlistIds] = useState<string[]>([]);
  const [isWishlistOpen, setIsWishlistOpen] = useState(false);
  const [showPublicImpact, setShowPublicImpact] = useState(false);
  const [showMerchantLanding, setShowMerchantLanding] = useState(false);
  // Set when a role landing page's call to action is pressed, so the auth
  // screen opens on signup with that role chosen instead of on the login form.
  const [signupIntent, setSignupIntent] = useState<{ role?: SignupRole } | null>(null);
  const [showNeighborLanding, setShowNeighborLanding] = useState(false);
  const [showNonprofitLanding, setShowNonprofitLanding] = useState(false);
  const [showCdfiLanding, setShowCdfiLanding] = useState(false);
  const [showMunicipalLanding, setShowMunicipalLanding] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [legalDoc, setLegalDoc] = useState<LegalDoc | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [impactData, setImpactData] = useState<{
    grossAmount: number;
    merchantNet: number;
    discountAmount: number;
    nonprofitDonation: number;
    nonprofitName: string;
    nonprofitMission: string;
  } | null>(null);
  const [lifetimeDonation, setLifetimeDonation] = useState<number>(() => {
    return parseFloat(localStorage.getItem('gc_lifetime_donation') ?? '0');
  });
  const [thankYouData, setThankYouData] = useState<{
    milestone: number;
    nonprofitName: string;
    nonprofitMission: string;
    lifetimeTotal: number;
  } | null>(null);
  // Prefer the user's elected real nonprofit; fall back to first real, then mock
  const electedReal = realNonprofits.find(n => n.id === store.currentUser?.electedNonprofitId);
  const selectedRealNonprofit = electedReal ?? realNonprofits[0] ?? null;
  // WAS: `nonprofits[0] ?? null`. `nonprofits` is seeded [] and its only setter
  // is `setNonprofits(prev => prev.map(...))`, which can never add an element --
  // so this was permanently null, and CartDrawer dereferenced `.id` off it on
  // every Place Order click. Checkout threw a TypeError in the click handler
  // before any request was sent: no order, no toast, no error. Nobody could buy
  // anything. It also hid the commercial co-venture disclosure, which renders
  // behind `{selectedNonprofit && ...}`.
  //
  // `realNonprofits` IS populated (neighborService.listNonprofits below), so the
  // cart now takes its cause from there, mapped onto the Nonprofit shape.
  const selectedNonprofit: Nonprofit | null = selectedRealNonprofit
    ? {
        id: selectedRealNonprofit.id,
        name: selectedRealNonprofit.orgName ?? selectedRealNonprofit.name ?? '',
        description: selectedRealNonprofit.missionStatement ?? selectedRealNonprofit.description ?? '',
        category: selectedRealNonprofit.category ?? '',
        logoUrl: selectedRealNonprofit.logoUrl ?? '',
      }
    : null;

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ message, type });
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  };

  useEffect(() => { registerToastHandler(showToast); }, []);

  useEffect(() => {
    neighborService.listNonprofits().then(setRealNonprofits).catch(() => {});
  }, []);

  // Land each role somewhere that makes sense for them.
  //
  // activeView defaults to 'MAIN', the shopper marketplace, for everybody --
  // so a merchant or nonprofit finished signing up and arrived on a page for
  // browsing other people's listings, with no indication that they still had
  // to set up payouts before they could trade at all. Their portal is where
  // the next step actually lives.
  //
  // Runs ONCE per session, guarded by a ref: after this, navigation is the
  // user's. Re-routing on every render would trap them in their portal.
  const landedRef = useRef(false);
  useEffect(() => {
    if (landedRef.current || !store.currentUser) return;
    landedRef.current = true;
    switch (store.currentUser.role) {
      case 'MERCHANT':
        store.setActiveView('MERCHANT_PORTAL');
        break;
      case 'NONPROFIT':
        store.setActiveView('NONPROFIT_PORTAL');
        break;
      case 'CDFI':
        store.setActiveView('CDFI_DASHBOARD');
        break;
      default:
        // Neighbors, and platform staff, start on the marketplace.
        break;
    }
  }, [store.currentUser]);

  // Nobody stays on a screen that is not theirs.
  //
  // The navigation has always hidden screens by role, but the screens rendered
  // on activeView alone, so the menu was the only thing between a neighbour and
  // the admin portal. This sends anyone on a screen their role may not see back
  // to the marketplace, and the render below refuses to draw it even for the
  // frame before this runs. The server refuses the admin APIs to non-platform
  // callers independently -- this is about what is drawn, not what is fetched.
  useEffect(() => {
    if (!store.effectiveRole) return;
    if (!canViewAs(store.activeView, store.effectiveRole)) {
      store.setActiveView(FALLBACK_VIEW);
    }
  }, [store.activeView, store.effectiveRole]);

  useEffect(() => {
    // Clean launch: never seed demo login accounts into the browser; shed any legacy seed.
    localStorage.removeItem('gc_mock_users');
    const savedReviews = localStorage.getItem('gc_reviews');
    if (savedReviews) setReviews(JSON.parse(savedReviews));
    const savedWishlist = localStorage.getItem('gc_wishlist');
    if (savedWishlist) setWishlistIds(JSON.parse(savedWishlist));
  }, []);

  const handleAddReview = (review: Review) => {
    const updated = [review, ...reviews];
    setReviews(updated);
    localStorage.setItem('gc_reviews', JSON.stringify(updated));
  };

  const handleAddToWishlist = (productId: string) => {
    if (wishlistIds.includes(productId)) return;
    const updated = [...wishlistIds, productId];
    setWishlistIds(updated);
    localStorage.setItem('gc_wishlist', JSON.stringify(updated));
    showToast('Saved to wishlist', 'success');
  };

  const handleRemoveFromWishlist = (productId: string) => {
    const updated = wishlistIds.filter(id => id !== productId);
    setWishlistIds(updated);
    localStorage.setItem('gc_wishlist', JSON.stringify(updated));
    showToast('Removed from wishlist', 'info');
  };

  const handleUpdateNonprofit = (updated: Nonprofit) => {
    setNonprofits(prev => prev.map(n => n.id === updated.id ? updated : n));
  };

  const handleCheckout = async (order: Order) => {
    try {
      const payload = {
        items: store.cart.map(item => ({
          merchantId: item.product.merchantId,
          productServiceId: item.product.id,
          nonprofitId: selectedRealNonprofit?.id ?? store.currentUser?.electedNonprofitId ?? undefined,
        })),
        paymentMethod: store.paymentMethod,
        discountWaived: order.isDiscountWaived,
        waivedToInitiativeId: order.targetProjectId,
        creditsToApply: order.appliedCredits,
      };
      const response = await marketplaceService.checkout(payload);

      // A deferred CARD sale is not paid yet. The backend writes the
      // transaction as PENDING and returns a Stripe Checkout URL; sending the
      // neighbor there is the entire point of the call.
      //
      // This used to fall straight through to the code below, which adds the
      // order to the list, shows the impact screen and empties the cart -- so
      // a card checkout told the neighbor their purchase had succeeded and
      // their nonprofit had been funded while no money had moved and they had
      // never seen a payment page.
      //
      // The cart is deliberately NOT cleared here: if they abandon Stripe, the
      // cart is still waiting for them. The PENDING rows they leave behind are
      // excluded from every financial figure and are swept by
      // scripts/reconcile-transactions.mjs.
      if (response.awaitingPayment && response.checkoutUrl) {
        showToast('Taking you to secure payment…', 'info');
        window.location.href = response.checkoutUrl;
        return;
      }

      const updatedOrders = [...store.orders, ...response.orders];
      store.updateOrders(updatedOrders);
      const profile = await authService.getProfile();
      store.updateUser(profile);
      if (store.paymentMethod === 'CARD') {
        store.setSelectedInvoiceOrder(response.orders[0]);
      }
      store.setIsCartOpen(false);
      store.setCart([]);
      const completedOrder = response.orders[0];
      if (completedOrder?.accounting) {
        setImpactData({
          grossAmount:       Number(completedOrder.grossAmount),
          merchantNet:       Number(completedOrder.accounting.merchantNet),
          discountAmount:    Number(completedOrder.totalDiscount ?? completedOrder.accounting.grossProfit ?? 0),
          nonprofitDonation: Number(completedOrder.accounting.donationAmount),
          nonprofitName:     selectedRealNonprofit?.orgName ?? (selectedNonprofit?.name ?? ''),
          nonprofitMission:  selectedRealNonprofit?.missionStatement ?? (selectedNonprofit?.description ?? ''),
        });
      }
    } catch (error) {
      console.error('Checkout failed:', error);
      showToast('Checkout failed. Please try again.', 'error');
    }
  };

  // The confirmation link short-circuits everything, signed in or not: the token
  // is the proof, so it must not depend on which account this device happens to
  // hold a session for. Placed above the auth-loading splash so following the
  // link never flashes the login screen first.
  if (verifyToken) {
    return (
      <EmailVerificationLanding
        token={verifyToken}
        onDone={() => {
          // Drop the token from the URL so a refresh does not re-run it, and
          // fall through to whatever the session warrants.
          try {
            window.history.replaceState({}, '', '/');
          } catch {
            /* non-fatal; the state change below still moves the app on */
          }
          setVerifyToken(null);
        }}
      />
    );
  }

  // While a stored session token is being verified, show a branded splash instead
  // of flashing the login screen for already-authenticated users on hard refresh.
  if (store.authLoading) {
    return (
      <div className="min-h-screen bg-[#FDFCFE] flex items-center justify-center" role="status" aria-live="polite">
        <div className="flex flex-col items-center gap-4">
          <BrandLogo variant="GOLD" className="transform scale-90" />
          <div className="w-8 h-8 border-4 border-[#7851A9]/20 border-t-[#7851A9] rounded-full animate-spin" />
          <span className="sr-only">Loading your account…</span>
        </div>
      </div>
    );
  }

  if (!store.currentUser) {
    if (showPublicImpact) {
      return <Suspense fallback={null}><PublicImpactDashboard onClose={() => setShowPublicImpact(false)} onJoin={() => setShowPublicImpact(false)} /></Suspense>;
    }
    if (showMerchantLanding) {
      return <Suspense fallback={null}><MerchantLandingPage onBack={() => setShowMerchantLanding(false)} onSignUp={() => { setShowMerchantLanding(false); setSignupIntent({ role: 'MERCHANT' }); }} /></Suspense>;
    }
    if (showNeighborLanding) {
      return <Suspense fallback={null}><NeighborLandingPage onBack={() => setShowNeighborLanding(false)} onSignUp={() => { setShowNeighborLanding(false); setSignupIntent({ role: 'NEIGHBOR' }); }} /></Suspense>;
    }
    if (showNonprofitLanding) {
      return <Suspense fallback={null}><NonprofitLandingPage onBack={() => setShowNonprofitLanding(false)} onSignUp={() => { setShowNonprofitLanding(false); setSignupIntent({ role: 'NONPROFIT' }); }} /></Suspense>;
    }
    if (showCdfiLanding) {
      return <Suspense fallback={null}><CdfiLandingPage onBack={() => setShowCdfiLanding(false)} onSignUp={() => { setShowCdfiLanding(false); setSignupIntent({ role: 'CDFI' }); }} /></Suspense>;
    }
    if (showMunicipalLanding) {
      return <Suspense fallback={null}><MunicipalLandingPage onBack={() => setShowMunicipalLanding(false)} onSignUp={() => { setShowMunicipalLanding(false); setSignupIntent({}); }} /></Suspense>;
    }
    return (
      <div>
        {legalDoc && <LegalPages doc={legalDoc} onClose={() => setLegalDoc(null)} onSelect={setLegalDoc} />}
        <AuthSystem
          onLogin={store.login}
          onShowLegal={setLegalDoc}
          resetToken={RESET_TOKEN_FROM_URL}
          initialView={signupIntent || INVITE_CODE_FROM_URL ? 'SIGNUP' : undefined}
          inviteCode={INVITE_CODE_FROM_URL}
          initialRole={signupIntent?.role}
        />
        {/* ── Pre-login role selector bar ─────────────────────────────────────
            Two rows: primary actions (top) and partner channels (bottom).
            Each button uses the same elevated glass-pill treatment. ───────── */}
        {/* In flow on a phone, floating from sm up. At 375px these six pills
            wrap to six rows and, fixed, covered the ACCESS CIRCLE button, the
            signup link and the Terms/Privacy links on first paint -- on the
            device most launch traffic arrives on. */}
        <div className="relative mt-10 pb-10 flex flex-col items-center gap-2 px-4 sm:fixed sm:bottom-6 sm:left-0 sm:right-0 sm:mt-0 sm:pb-0 sm:z-50">
          {/* Row 1 — primary audience CTAs */}
          <div className="flex flex-wrap justify-center gap-2">
            <button
              onClick={() => setShowPublicImpact(true)}
              className="px-5 py-2.5 bg-white/90 backdrop-blur-md rounded-2xl shadow-xl border border-[#CA9CE1]/30 text-[10px] font-black text-[#7851A9] uppercase tracking-widest hover:shadow-2xl hover:scale-105 transition-all"
            >
              View Community Impact
            </button>
            <button
              onClick={() => setShowNeighborLanding(true)}
              className="px-5 py-2.5 bg-emerald-600/90 backdrop-blur-md rounded-2xl shadow-xl border border-emerald-600 text-[10px] font-black text-white uppercase tracking-widest hover:shadow-2xl hover:scale-105 transition-all"
            >
              Join as a Neighbor
            </button>
            <button
              onClick={() => setShowMerchantLanding(true)}
              className="px-5 py-2.5 bg-[#7851A9]/90 backdrop-blur-md rounded-2xl shadow-xl border border-[#7851A9] text-[10px] font-black text-white uppercase tracking-widest hover:shadow-2xl hover:scale-105 transition-all"
            >
              Become a Merchant
            </button>
          </div>
          {/* Row 2 — partner & institutional channels */}
          <div className="flex flex-wrap justify-center gap-2">
            <button
              onClick={() => setShowNonprofitLanding(true)}
              className="px-5 py-2.5 bg-white/85 backdrop-blur-md rounded-2xl shadow-lg border border-[#A20021]/20 text-[10px] font-black text-[#A20021] uppercase tracking-widest hover:shadow-xl hover:scale-105 transition-all"
            >
              Register Your Nonprofit
            </button>
            <button
              onClick={() => setShowCdfiLanding(true)}
              className="px-5 py-2.5 bg-white/85 backdrop-blur-md rounded-2xl shadow-lg border border-[#C2A76F]/30 text-[10px] font-black text-[#9a7d3a] uppercase tracking-widest hover:shadow-xl hover:scale-105 transition-all"
            >
              CDFI Partnership
            </button>
            <button
              onClick={() => setShowMunicipalLanding(true)}
              className="px-5 py-2.5 bg-white/85 backdrop-blur-md rounded-2xl shadow-lg border border-[#1e3a5f]/20 text-[10px] font-black text-[#1e3a5f] uppercase tracking-widest hover:shadow-xl hover:scale-105 transition-all"
            >
              Municipal Partner
            </button>
          </div>
        </div>
      </div>
    );
  }

  const filteredProducts = store.products;

  const viewLabels: Partial<Record<typeof store.activeView, string>> = {
    MAIN: 'Marketplace',
    PUBLIC_LEDGER: 'Public Ledger',
    IMPACT: 'My Impact',
    REFERRALS: 'Refer a Merchant',
    COMMUNITY_NEEDS: 'Community Needs',
    COMMUNITY_INITIATIVES: 'Initiatives',
    ORDER_HISTORY: 'Order History',
    NONPROFIT_SELECTION: 'Choose a Cause',
    GOVERNANCE: 'Governance',
    LEADERBOARD: 'Leaderboard',
    FAQ: 'FAQ',
    IMPACT_MAP: 'Impact Map',
    NONPROFIT_PORTAL: 'Nonprofit Portal',
    MERCHANT_PORTAL: 'Merchant Portal',
    ADMIN_PORTAL: 'Admin Portal',
    PROFILE: 'My Profile',
    TAX_CENTER: 'Tax Center',
    SCHEDULE: 'Schedule',
    CATALOG_UPLOAD: 'Catalog Upload',
  };
  const currentViewLabel = viewLabels[store.activeView] || '';

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-[#FDFCFE] flex flex-col font-sans relative overflow-x-hidden">
        {/* Renders nothing once the address is confirmed. Present because the
            publish/buy/sell gate without a way to request a new link is a trap:
            the link expires after 24 hours. */}
        <EmailConfirmationBanner />
        {store.impersonationRole && (
          <div className="sticky top-0 z-[110] bg-[#A20021] text-white px-4 py-2 flex items-center justify-between text-xs font-black uppercase tracking-widest">
            <span>Admin Impersonation Active — Viewing as {store.impersonationRole}</span>
            <button
              onClick={() => store.setImpersonationRole(null)}
              className="px-3 py-1 bg-white text-[#A20021] rounded-lg hover:bg-red-50 transition-colors"
            >
              Return to Admin
            </button>
          </div>
        )}
        <nav className="sticky top-0 z-[100] bg-white/90 backdrop-blur-xl border-b border-[#CA9CE1]/30 shadow-sm">
          {/* Top bar */}
          <div className="px-2 sm:px-4 py-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 sm:gap-3 min-w-0 shrink">
              <button onClick={() => setIsMenuOpen(!isMenuOpen)} className="p-1.5 sm:p-2 rounded-xl text-slate-600 hover:bg-slate-100 active:bg-slate-200 transition-colors shrink-0" aria-label="Toggle menu">
                {isMenuOpen ? (
                  <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                ) : (
                  <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" /></svg>
                )}
              </button>
              <div className="min-w-0 overflow-hidden">
                <BrandLogo variant="GOLD" className="transform scale-[0.6] sm:scale-75 origin-left cursor-pointer" onClick={() => { store.setActiveView('MAIN'); setIsMenuOpen(false); }} />
              </div>
            </div>
            <div className="hidden md:flex items-center gap-3">
              {currentViewLabel && (
                <span className="text-xs font-bold text-slate-400 truncate max-w-[120px]">{currentViewLabel}</span>
              )}
              {/* REMOVED: a pulsing live-telemetry pill reading
                  "{N} nodes · $Xk flowing". merchantCount counted the distinct
                  merchants on the CURRENT PAGE of listings and nonprofitCount
                  the distinct causes in THIS user's own orders, while the
                  volume came from this browser's localStorage -- all three
                  presented as network-wide live figures. There is nothing to
                  put here until platform-wide stats exist. */}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button onClick={() => setIsWishlistOpen(true)} aria-label={`Wishlist, ${wishlistIds.length} item${wishlistIds.length === 1 ? '' : 's'}`} className="p-1.5 sm:p-2.5 bg-white rounded-xl sm:rounded-2xl border border-[#CA9CE1]/30 relative">
                <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" /></svg>
                {wishlistIds.length > 0 && <span aria-hidden="true" className="absolute -top-1 -right-1 w-4 h-4 bg-[#A20021] text-white text-[7px] font-black rounded-full flex items-center justify-center">{wishlistIds.length}</span>}
              </button>
              <button onClick={() => store.setIsCartOpen(true)} aria-label={`Cart, ${store.cart.length} item${store.cart.length === 1 ? '' : 's'}`} className="p-1.5 sm:p-2.5 bg-white rounded-xl sm:rounded-2xl border border-[#CA9CE1]/30 relative">
                <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" /></svg>
                {store.cart.length > 0 && <span aria-hidden="true" className="absolute -top-1 -right-1 w-4 h-4 bg-[#7851A9] text-white text-[7px] font-black rounded-full flex items-center justify-center">{store.cart.length}</span>}
              </button>
              <button onClick={() => store.setActiveView('PROFILE')} aria-label="Your profile" className="p-1.5 sm:p-2.5 bg-white rounded-xl sm:rounded-2xl border border-[#CA9CE1]/30">
                <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
              </button>
              <button onClick={store.logout} className="px-2 sm:px-3 py-1.5 sm:py-2 bg-white rounded-xl sm:rounded-2xl text-[#A20021] border border-red-100 font-black text-[10px] sm:text-[10px] uppercase tracking-wide">Out</button>
            </div>
          </div>

          {/* Dropdown menu */}
          {isMenuOpen && (
            <div className="absolute top-full left-0 right-0 z-[99] bg-white border-t border-slate-100 px-3 py-3 flex flex-col gap-0.5 max-h-[75vh] overflow-y-auto shadow-xl">
              <MenuBtn active={store.activeView === 'MAIN'} onClick={() => { store.setActiveView('MAIN'); setIsMenuOpen(false); }} label="Marketplace" />
              <MenuBtn active={store.activeView === 'PUBLIC_LEDGER'} onClick={() => { store.setActiveView('PUBLIC_LEDGER'); setIsMenuOpen(false); }} label="Public Ledger" />
              <MenuBtn active={store.activeView === 'IMPACT'} onClick={() => { store.setActiveView('IMPACT'); setIsMenuOpen(false); }} label="Impact" />
              <MenuBtn active={store.activeView === 'COMMUNITY_NEEDS'} onClick={() => { store.setActiveView('COMMUNITY_NEEDS'); setIsMenuOpen(false); }} label="Community Needs" />
              <MenuBtn active={store.activeView === 'COMMUNITY_INITIATIVES'} onClick={() => { store.setActiveView('COMMUNITY_INITIATIVES'); setIsMenuOpen(false); }} label="Initiatives" />
              <MenuBtn active={store.activeView === 'ORDER_HISTORY'} onClick={() => { store.setActiveView('ORDER_HISTORY'); setIsMenuOpen(false); }} label="Orders" />
              <MenuBtn active={store.activeView === 'NONPROFIT_SELECTION'} onClick={() => { store.setActiveView('NONPROFIT_SELECTION'); setIsMenuOpen(false); }} label="Causes" />
              <MenuBtn active={store.activeView === 'GOVERNANCE'} onClick={() => { store.setActiveView('GOVERNANCE'); setIsMenuOpen(false); }} label="Governance" />
              <MenuBtn active={store.activeView === 'LEADERBOARD'} onClick={() => { store.setActiveView('LEADERBOARD'); setIsMenuOpen(false); }} label="Leaderboard" />
              <MenuBtn active={store.activeView === 'IMPACT_MAP'} onClick={() => { store.setActiveView('IMPACT_MAP'); setIsMenuOpen(false); }} label="Impact Map" />
              <MenuBtn active={store.activeView === 'FAQ'} onClick={() => { store.setActiveView('FAQ'); setIsMenuOpen(false); }} label="FAQ" />

              {store.effectiveRole === 'NONPROFIT' && (
                <>
                  <div className="mt-3 mb-1 px-3 text-[10px] font-black text-[#7851A9] uppercase tracking-widest border-t border-slate-100 pt-3">Nonprofit</div>
                  <MenuBtn active={store.activeView === 'NONPROFIT_PORTAL'} onClick={() => { store.setActiveView('NONPROFIT_PORTAL'); setIsMenuOpen(false); }} label="Nonprofit Portal" />
                  {/* The referral screen existed and rendered, but nothing in the
                      navigation pointed at it -- so a nonprofit's referral code,
                      the thing a merchant has to type at signup for any bonus to
                      ever be earned, was unreachable. */}
                  <MenuBtn active={store.activeView === 'REFERRALS'} onClick={() => { store.setActiveView('REFERRALS'); setIsMenuOpen(false); }} label="Refer a Merchant" />
                  <MenuBtn active={store.activeView === 'TAX_CENTER'} onClick={() => { store.setActiveView('TAX_CENTER'); setIsMenuOpen(false); }} label="Tax Center" />
                </>
              )}

              {store.effectiveRole === 'MERCHANT' && (
                <>
                  <div className="mt-3 mb-1 px-3 text-[10px] font-black text-[#7851A9] uppercase tracking-widest border-t border-slate-100 pt-3">Merchant</div>
                  <MenuBtn active={store.activeView === 'MERCHANT_PORTAL'} onClick={() => { store.setActiveView('MERCHANT_PORTAL'); setIsMenuOpen(false); }} label="Merchant Portal" />
                  <MenuBtn active={store.activeView === 'SCHEDULE'} onClick={() => { store.setActiveView('SCHEDULE'); setIsMenuOpen(false); }} label="Schedule" />
                  <MenuBtn active={store.activeView === 'NETTING'} onClick={() => { store.setActiveView('NETTING'); setIsMenuOpen(false); }} label="Netting" />
                  <MenuBtn active={store.activeView === 'DATA_COOP'} onClick={() => { store.setActiveView('DATA_COOP'); setIsMenuOpen(false); }} label="Data Co-op" />
                  <MenuBtn active={store.activeView === 'BENEFITS'} onClick={() => { store.setActiveView('BENEFITS'); setIsMenuOpen(false); }} label="Benefits" />
                  <MenuBtn active={store.activeView === 'SUPPLY_CHAIN'} onClick={() => { store.setActiveView('SUPPLY_CHAIN'); setIsMenuOpen(false); }} label="Supply Chain" />
                  <MenuBtn active={store.activeView === 'MERCHANT_INCENTIVES'} onClick={() => { store.setActiveView('MERCHANT_INCENTIVES'); setIsMenuOpen(false); }} label="Incentives" />
                  <MenuBtn active={store.activeView === 'TAX_CENTER'} onClick={() => { store.setActiveView('TAX_CENTER'); setIsMenuOpen(false); }} label="Tax Center" />
                  {/* Catalog Upload is deliberately NOT linked. The flow charges
                      $75-$500 through Stripe Checkout before a merchant has made a
                      sale, and Stripe is still on placeholder keys -- a merchant
                      reaching it today would either hit an error after choosing a
                      tier, or get billed for real the moment live keys land.
                      The route below still renders, so restoring this is one line
                      once the feature is ready to take money. */}
                </>
              )}

              {store.effectiveRole === 'CDFI' && (
                <>
                  <div className="mt-3 mb-1 px-3 text-[10px] font-black text-[#7851A9] uppercase tracking-widest border-t border-slate-100 pt-3">CDFI</div>
                  <MenuBtn active={store.activeView === 'CDFI_DASHBOARD'} onClick={() => { store.setActiveView('CDFI_DASHBOARD'); setIsMenuOpen(false); }} label="CDFI Portal" />
                </>
              )}

              {(store.effectiveRole === 'PLATFORM' || store.effectiveRole === 'PLATFORM_VIEWER') && (
                <>
                  <div className="mt-3 mb-1 px-3 text-[10px] font-black text-[#7851A9] uppercase tracking-widest border-t border-slate-100 pt-3">Admin</div>
                  <MenuBtn active={store.activeView === 'ADMIN_NETTING'} onClick={() => { store.setActiveView('ADMIN_NETTING'); setIsMenuOpen(false); }} label="Netting Admin" />
                  <MenuBtn active={store.activeView === 'ADMIN_RECONCILIATION'} onClick={() => { store.setActiveView('ADMIN_RECONCILIATION'); setIsMenuOpen(false); }} label="Reconciliation" />
                  <MenuBtn active={store.activeView === 'ADMIN_COOP'} onClick={() => { store.setActiveView('ADMIN_COOP'); setIsMenuOpen(false); }} label="Co-op Admin" />
                  <MenuBtn active={store.activeView === 'ADMIN_DATA_COOP'} onClick={() => { store.setActiveView('ADMIN_DATA_COOP'); setIsMenuOpen(false); }} label="Data Coop Admin" />
                  <MenuBtn active={store.activeView === 'ADMIN_IMPACT'} onClick={() => { store.setActiveView('ADMIN_IMPACT'); setIsMenuOpen(false); }} label="Impact Admin" />
                </>
              )}
            </div>
          )}
        </nav>

        <main id="main-content" className="flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 py-6 sm:py-12">
          <Suspense fallback={<div className="flex-1 flex items-center justify-center py-32">
            <div className="flex flex-col items-center gap-4">
              <div className="w-10 h-10 border-4 border-[#7851A9]/20 border-t-[#7851A9] rounded-full animate-spin" />
              <p className="text-xs font-black uppercase tracking-widest text-slate-400">Loading...</p>
            </div>
          </div>}>
            <AnimatePresence mode="wait">
            <motion.div
              key={store.activeView}
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
            >
            {/* The hard gate. The effect above returns someone to the
                marketplace, but an effect runs AFTER the first paint -- so
                without this, a screen that is not theirs would flash on the way
                out. Nothing below is reachable for a role the table in
                viewAccess.ts does not list. */}
            {!canViewAs(store.activeView, store.effectiveRole) ? (
              <div className="max-w-xl mx-auto py-24 text-center space-y-4">
                <h2 className="text-2xl font-black uppercase italic tracking-tighter text-black">Not available on this account</h2>
                <p className="text-sm font-medium text-slate-400">
                  This screen belongs to a different kind of account. Taking you back to the marketplace.
                </p>
              </div>
            ) : (
            <>
            {store.activeView === 'PROFILE' && store.currentUser && (
              <ProfileView user={store.currentUser} onUpdate={store.updateUser} />
            )}
            {store.activeView === 'NONPROFIT_SELECTION' && (
              <NonprofitSelectionView
                currentNonprofitId={store.currentUser?.electedNonprofitId}
                onSelect={(id) => store.patchUser({ electedNonprofitId: id })}
              />
            )}
            {store.activeView === 'ORDER_HISTORY' && <OrderHistoryView />}
            {store.activeView === 'IMPACT' && <ImpactDashboardView />}
            {store.activeView === 'COMMUNITY_INITIATIVES' && <CommunityInitiativesView />}
            {store.activeView === 'COMMUNITY_NEEDS' && <CommunityNeedsView nonprofits={nonprofits} allProducts={store.products} cart={store.cart} onFulfill={(product) => store.addToCart(product)} />}
            {store.activeView === 'NONPROFIT_PORTAL' && <NonprofitPortalView />}
            {store.activeView === 'MERCHANT_PORTAL' && <MerchantPortalView />}
            {store.activeView === 'ADMIN_PORTAL' && <AdminPortalView />}
            {store.activeView === 'TIMELINE' && (
              <TimelineView
                orders={store.orders}
                bookings={store.bookings}
                selectedNonprofit={selectedNonprofit}
                onInvoiceClick={store.setSelectedInvoiceOrder}
                onCancelBooking={(id, reason, method) =>
                  store.cancelBooking(id, reason, method).catch((e: any) =>
                    showToast(e?.message || 'Could not cancel that booking.', 'error'),
                  )
                }
                currentUser={store.currentUser}
                onNavigate={(v) => store.setActiveView(v as any)}
              />
            )}
            {store.activeView === 'PUBLIC_LEDGER' && <PublicLedgerView orders={store.orders} batches={store.batches} globalStats={store.globalStats} onToast={showToast} />}
            {store.activeView === 'LEADERBOARD' && <ImpactLeaderboard orders={store.orders} currentUserId={store.currentUser?.id} />}
            {store.activeView === 'FAQ' && <FAQSection role={store.effectiveRole!} />}
            {store.activeView === 'GOVERNANCE' && <GovernanceView proposals={store.proposals} waivedFundsLog={store.waivedFundsLog} currentUser={store.currentUser} onVote={store.castVote} onCreateProposal={store.createProposal} globalStats={store.globalStats} />}
            {store.activeView === 'ADMIN_NETTING' && <AdminNetting />}
            {store.activeView === 'ADMIN_RECONCILIATION' && <AdminReconciliation />}
            {store.activeView === 'ADMIN_COOP' && <AdminCoopActivation />}
            {store.activeView === 'ADMIN_DATA_COOP' && <AdminDataCoopDashboard />}
            {store.activeView === 'CREDITS' && <CreditDashboard />}
            {store.activeView === 'REFERRALS' && <ReferralDashboard />}
            {store.activeView === 'CDFI_DASHBOARD' && <CDFIDashboard />}
            {store.activeView === 'ADMIN_IMPACT' && <AdminImpactView />}
            {store.activeView === 'MUNICIPAL_PORTAL' && <MunicipalPartnerPortal />}
            {store.activeView === 'DATA_COOP' && <DataCoopDashboard />}
            {store.activeView === 'BENEFITS' && <BenefitsView />}
            {store.activeView === 'TAX_CENTER' && <TaxCenter orders={store.orders} user={store.currentUser!} />}
            {store.activeView === 'SCHEDULE' && store.effectiveRole === 'MERCHANT' && (
              <MerchantScheduleView
                bookings={store.bookings}
                availability={store.availability}
                onConfirm={(id) =>
                  store.confirmBooking(id).catch((e: any) =>
                    showToast(e?.message || 'Could not confirm that booking.', 'error'),
                  )
                }
                onComplete={(id, method) =>
                  store.completeBooking(id, method).catch((e: any) => {
                    showToast(e?.message || 'Could not complete that booking. Nothing was charged.', 'error');
                    return undefined;
                  })
                }
                onCancel={(id, reason, method) =>
                  store.cancelBooking(id, reason, method).catch((e: any) =>
                    showToast(e?.message || 'Could not cancel that booking.', 'error'),
                  )
                }
                onUpdateAvailability={(avail) =>
                  store.updateAvailability(avail).catch((e: any) =>
                    showToast(e?.message || 'Could not save your availability.', 'error'),
                  )
                }
              />
            )}
            {store.activeView === 'NETTING' && <NettingDashboard merchantId={store.currentUser?.merchantId || ''} />}
            {store.activeView === 'IMPACT_MAP' && (
              <ImpactMapView
                circles={[]}
                myCircle={undefined}
                currentUser={store.currentUser}
                onSendMessage={() => {}}
              />
            )}
            {store.activeView === 'SUPPLY_CHAIN' && <SupplyChainView />}
            {store.activeView === 'MERCHANT_INCENTIVES' && <MerchantIncentivesView />}
            {store.activeView === 'CATALOG_UPLOAD' && <CatalogUploadView />}

            {store.activeView === 'MAIN' && (

              <>
                <MarketplaceView
                  products={filteredProducts}
                  cart={store.cart}
                  effectiveRole={store.effectiveRole!}
                  selectedNonprofitName={selectedRealNonprofit?.orgName ?? (selectedNonprofit?.name ?? '')}
                  onProductClick={store.setSelectedProductDetail}
                  onShopperClick={() => store.setIsShopperOpen(true)}
                  regionName={store.selectedRegion.name}
                  policy={store.activePolicy}
                  isLoading={store.isLoading}
                  error={store.error}
                  onRetry={store.retry}
                  wishlistIds={wishlistIds}
                  onToggleWishlist={(id) => wishlistIds.includes(id) ? handleRemoveFromWishlist(id) : handleAddToWishlist(id)}
                  pagination={{
                    currentPage: store.currentPage,
                    totalPages: store.totalPages,
                    totalProducts: store.totalProducts,
                    pageSize: store.pageSize,
                    goToPage: store.goToPage,
                    nextPage: store.nextPage,
                    prevPage: store.prevPage,
                  }}
                />

                {store.effectiveRole === 'MERCHANT' && store.currentUser && (
                  <div className="space-y-24 mt-32">
                  </div>
                )}

                {store.effectiveRole === 'NONPROFIT' && (
                  <div className="space-y-24 mt-32">
                  </div>
                )}

                {(store.effectiveRole === 'PLATFORM' || store.effectiveRole === 'PLATFORM_VIEWER') && (
                  <div className="space-y-16">
                    <div className="bg-[#A20021]/5 border border-[#A20021]/20 p-8 rounded-[3rem] flex flex-col md:flex-row items-center justify-between gap-6">
                      <div>
                        <h3 className="text-xl font-black text-[#A20021] uppercase italic tracking-tighter">Admin Control Center</h3>
                        <p className="text-xs text-slate-500 font-medium">Manage platform-wide systems, users, and financials.</p>
                      </div>
                      <button onClick={() => store.setActiveView('ADMIN_PORTAL')} className="px-8 py-3 bg-[#A20021] text-white rounded-2xl text-xs font-black uppercase tracking-widest shadow-lg shadow-[#A20021]/20 hover:scale-105 transition-transform">
                        Enter Admin Portal
                      </button>
                    </div>

                    <div className="bg-[#A20021]/5 border border-[#A20021]/20 p-8 rounded-[3rem] flex flex-col md:flex-row items-center justify-between gap-6">
                      <div>
                        <h3 className="text-xl font-black text-[#A20021] uppercase italic tracking-tighter">Admin Impersonation Mode</h3>
                        <p className="text-xs text-slate-500 font-medium">Switch roles to troubleshoot MSA node experiences.</p>
                      </div>
                      <div className="flex gap-4">
                        {(['NEIGHBOR', 'MERCHANT', 'NONPROFIT', 'CDFI', null] as const).map(role => (
                          <button
                            key={role || 'PLATFORM'}
                            onClick={() => store.setImpersonationRole(role)}
                            className={`px-6 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${store.impersonationRole === role ? 'bg-[#A20021] text-white' : 'bg-white border border-slate-200 text-slate-400'}`}
                          >
                            {role || 'RESET'}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 p-8 rounded-[3rem] space-y-4">
                      <h3 className="text-sm font-black uppercase tracking-widest text-slate-400">Data Integrity Sync Report</h3>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        <SyncIndicator label="Gross Sales" value={`$${store.globalStats.totalInternalVolume.toLocaleString()}`} />
                        <SyncIndicator label="Vendor Count" value={store.globalStats.merchantCount.toString()} />
                        <SyncIndicator label="Impact Generated" value={`$${store.globalStats.totalDonations.toLocaleString()}`} />
                        <SyncIndicator label="Network Nodes" value={(store.globalStats.merchantCount + store.globalStats.nonprofitCount).toString()} />
                      </div>
                      <p className="text-[10px] text-slate-400 italic font-medium">
                        * Figures shown here are drawn from records on this device and from completed transactions. Network-wide measures are not yet available and are shown as — rather than estimated.
                      </p>
                    </div>

                    <AccountingHub
                      orders={store.orders}
                      currentRole="PLATFORM"
                      products={store.products}
                      onUpdateProduct={store.updateProduct}
                      globalStats={store.globalStats}
                    />
                  </div>
                )}
              </>
            )}
            </>
            )}
            </motion.div>
            </AnimatePresence>
          </Suspense>
        </main>

        <CartDrawer
          isOpen={store.isCartOpen}
          onClose={() => store.setIsCartOpen(false)}
          cart={store.cart}
          setCart={store.setCart}
          updateQuantity={store.updateQuantity}
          removeFromCart={store.removeFromCart}
          paymentMethod={store.paymentMethod}
          setPaymentMethod={store.setPaymentMethod}
          selectedNonprofit={selectedNonprofit}
          onCheckout={handleCheckout}
          currentUser={store.currentUser}
          policy={store.activePolicy}
          projects={store.projects}
        />
        <ProductDetailModal
          product={store.selectedProductDetail}
          onClose={() => store.setSelectedProductDetail(null)}
          onAddToCart={store.addToCart}
          onAddToWishlist={handleAddToWishlist}
          reviews={reviews}
          onAddReview={handleAddReview}
          currentUserId={store.currentUser?.id}
          orders={store.orders}
          onToast={showToast}
          selectedNonprofitName={selectedRealNonprofit?.orgName ?? (selectedNonprofit?.name ?? '')}
        />
        <WishlistDrawer
          isOpen={isWishlistOpen}
          onClose={() => setIsWishlistOpen(false)}
          wishlistIds={wishlistIds}
          products={store.products}
          onAddToCart={store.addToCart}
          onRemoveFromWishlist={handleRemoveFromWishlist}
        />
        <PersonalShopper
          isOpen={store.isShopperOpen}
          onClose={() => store.setIsShopperOpen(false)}
          orders={store.orders}
          availableProducts={store.products}
          currentNonprofit={selectedNonprofit}
          onAddToCart={store.addToCart}
        />
        <footer className="border-t border-[#CA9CE1]/20 mt-12 py-6 px-4">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">© {new Date().getFullYear()} Good Circles</p>
            <div className="flex gap-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">
              <button onClick={() => setLegalDoc('terms')} className="hover:text-[#7851A9] transition-colors">Terms</button>
              <span aria-hidden="true">·</span>
              <button onClick={() => setLegalDoc('privacy')} className="hover:text-[#7851A9] transition-colors">Privacy</button>
              <span aria-hidden="true">·</span>
              <button onClick={() => setLegalDoc('cookies')} className="hover:text-[#7851A9] transition-colors">Cookies</button>
            </div>
          </div>
        </footer>
        {legalDoc && <LegalPages doc={legalDoc} onClose={() => setLegalDoc(null)} onSelect={setLegalDoc} />}
        <ActivityTicker />
        {toast && (
          <div
            role={toast.type === 'error' ? 'alert' : 'status'}
            aria-live={toast.type === 'error' ? 'assertive' : 'polite'}
            className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-[200] px-6 py-3 rounded-2xl shadow-2xl text-white text-sm font-black uppercase tracking-widest transition-all animate-in slide-in-from-bottom-4 duration-300 ${toast.type === 'error' ? 'bg-[#A20021]' : toast.type === 'info' ? 'bg-slate-700' : 'bg-emerald-600'}`}
          >
            {toast.message}
          </div>
        )}
        {impactData && (
          <PurchaseImpactAnimation
            isVisible={!!impactData}
            onClose={() => {
              const donation = impactData.nonprofitDonation;
              const milestone = getNextMilestone(lifetimeDonation, donation);
              const newTotal = lifetimeDonation + donation;
              setLifetimeDonation(newTotal);
              localStorage.setItem('gc_lifetime_donation', String(newTotal));
              setImpactData(null);
              if (milestone) {
                setThankYouData({
                  milestone,
                  nonprofitName: impactData.nonprofitName,
                  nonprofitMission: impactData.nonprofitMission,
                  lifetimeTotal: newTotal,
                });
              }
            }}
            grossAmount={impactData.grossAmount}
            merchantNet={impactData.merchantNet}
            discountAmount={impactData.discountAmount}
            nonprofitDonation={impactData.nonprofitDonation}
            nonprofitName={impactData.nonprofitName}
            nonprofitMission={impactData.nonprofitMission}
          />
        )}
        {thankYouData && (
          <NonprofitThankYouModal
            isVisible={!!thankYouData}
            onClose={() => setThankYouData(null)}
            milestone={thankYouData.milestone}
            nonprofitName={thankYouData.nonprofitName}
            nonprofitMission={thankYouData.nonprofitMission}
            lifetimeTotal={thankYouData.lifetimeTotal}
          />
        )}
      </div>
    </ErrorBoundary>
  );
};

const SyncIndicator = ({ label, value }: { label: string, value: string }) => (
  <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100">
    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">{label}</p>
    <p className="text-sm font-black text-black">{value}</p>
  </div>
);

const NavBtn = ({ active, onClick, label }: any) => (
  <button onClick={onClick} className={`text-[10px] font-black uppercase tracking-[0.2em] transition-colors hover:text-black ${active ? 'text-[#7851A9]' : 'text-slate-400'}`}>{label}</button>
);

const MenuBtn = ({ active, onClick, label }: any) => (
  <button onClick={onClick} className={`w-full text-left px-4 py-3.5 rounded-xl font-black text-xs uppercase tracking-widest transition-all ${active ? 'bg-[#7851A9] text-white shadow-md' : 'text-slate-600 hover:bg-slate-50 hover:text-black'}`}>{label}</button>
);

export default App;
