
import { useIdentityStore } from './useIdentityStore';
import { useInventoryStore } from './useInventoryStore';
import { useLedgerStore } from './useLedgerStore';
import { useCartStore } from './useCartStore';
import { useViewStore } from './useViewStore';
import { useRegionalStore } from './useRegionalStore';
import { useWalletStore } from './useWalletStore';
import { useGovernanceStore } from './useGovernanceStore';
import { useProjectStore } from './useProjectStore';
import { useBookingStore } from './useBookingStore';
import { Order, TreasuryStats } from '../types';
import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react';

export interface GlobalStats extends TreasuryStats {
  merchantCount: number;
  nonprofitCount: number;
}

function useGoodCirclesStoreInstance() {
  const identity = useIdentityStore();
  const inventory = useInventoryStore();
  const ledger = useLedgerStore();
  const cart = useCartStore();
  const view = useViewStore();
  const regional = useRegionalStore();
  const wallet = useWalletStore(identity.currentUser, identity.updateUser);
  const governance = useGovernanceStore(identity.currentUser, identity.updateUser);
  const project = useProjectStore(identity.currentUser, identity.updateUser);
  const booking = useBookingStore(identity.currentUser);

  const globalStats: GlobalStats = useMemo(() => {
    const uniqueMerchants = new Set(inventory.products.map(p => p.merchantId));
    const uniqueNonprofits = new Set(ledger.orders.map(o => o.selectedNonprofitId));

    return {
      ...ledger.treasuryStats,
      merchantCount: uniqueMerchants.size,
      nonprofitCount: uniqueNonprofits.size
    };
  }, [inventory.products, ledger.orders, ledger.treasuryStats]);

  // GCLA Settlement Coordinator: Distributes funds across the ecosystem nodes
  const coordinateSettlement = (order: Order) => {
    console.log(`[GCLA] Settling Order ${order.id} for Merchant ${order.items[0]?.product.merchantId}`);
  };

  return {
    // Identity Domain
    ...identity,

    // Inventory Domain
    ...inventory,

    // Auth-loading flag, exposed under a distinct key because `...inventory`'s
    // own `isLoading` (products fetch) shadows identity's in the spread above.
    // Used to gate the initial render so the login screen doesn't flash on
    // refresh while the stored session token is being verified.
    authLoading: identity.isLoading,
    
    // Ledger Domain
    ...ledger,
    
    // Cart Domain
    ...cart,
    
    // UI/View Domain
    ...view,

    // Regional Domain
    ...regional,

    // Wallet/Banking Domain
    wallet: wallet.wallet,
    walletLoadFailed: wallet.walletLoadFailed,
    walletBalance: wallet.balance,
    creditBalance: wallet.creditBalance,
    topUp: wallet.topUp,
    withdraw: wallet.withdraw,
    refundToWallet: wallet.refundToWallet,
    coordinateSettlement,

    // Governance Domain
    ...governance,
    waivedFundsLog: governance.waivedFundsLog,
    logWaivedFunds: governance.logWaivedFunds,

    // Project Domain
    projects: project.projects,
    voteOnProject: project.voteOnProject,
    contributeToProject: project.contributeToProject,

    // Booking Domain
    ...booking,

    // Global Synced Stats
    globalStats
  };
}

/**
 * ONE instance, shared.
 *
 * Until 20 December this was a plain hook with no provider, so every one of its
 * fourteen call sites got its OWN copy of all ten stores: its own identity store
 * running its own initAuth, its own wallet store fetching its own balance, its
 * own governance and booking stores, and so on. That is what made a single page
 * load cost 24 API calls with 9 of them repeats — not one effect firing twice,
 * but several independent copies each firing once. It is also why the wallet
 * calls repeated despite useWalletStore being correctly keyed on user?.id:
 * there was never a single wallet store to key.
 *
 * The traffic was the cheaper half of the problem. The copies shared no state,
 * so logout() in one left the others holding a signed-in user, and patchUser
 * updated one copy while the rest never saw it. Nothing had visibly broken
 * because the app is small and re-reads most things from the server, but it was
 * a bug waiting for a quiet moment.
 *
 * The composition above is unchanged. It is called once, here, and handed to
 * everyone through context — so every call site keeps exactly the shape it had
 * and none of them needed editing.
 */
export type GoodCirclesStore = ReturnType<typeof useGoodCirclesStoreInstance>;

const GoodCirclesContext = createContext<GoodCirclesStore | null>(null);

export function GoodCirclesProvider({ children }: { children: ReactNode }) {
  const store = useGoodCirclesStoreInstance();
  // createElement rather than JSX because this is a .ts file.
  return createElement(GoodCirclesContext.Provider, { value: store }, children);
}

export function useGoodCirclesStore(): GoodCirclesStore {
  const store = useContext(GoodCirclesContext);
  if (!store) {
    // Loud rather than silent. A missing provider would quietly hand every
    // caller its own copy again, which is precisely the bug this replaced.
    throw new Error(
      'useGoodCirclesStore was called outside GoodCirclesProvider. Wrap the tree in it (see index.tsx).',
    );
  }
  return store;
}
