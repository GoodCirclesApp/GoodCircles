
import { useEffect, useState } from 'react';
import { Product, CartItem } from '../types';
import { showToast } from './toast';

/**
 * The basket survives a refresh.
 *
 * It was plain useState and nothing else -- no storage of any kind -- so it
 * emptied on every page refresh, every tab close, every accidental
 * back-navigation, and whenever a phone browser reclaimed the tab's memory in
 * the background. A shopper filling a basket on a patchy connection could lose
 * it without doing anything wrong, and would have no reason to think the site
 * had done it rather than them.
 *
 * This is the browser half. Saving a basket to the member's account, so it
 * follows them between devices, is the January piece and reads this same shape.
 */
const CART_STORAGE_KEY = 'gc_cart';

/**
 * Baskets older than a week are dropped rather than restored. The prices in a
 * stored item are a snapshot, and the server recomputes the authoritative split
 * from the listing at checkout -- so a stale price cannot produce the wrong
 * money, but it can show a shopper a figure that is no longer true. A week is
 * short enough to keep that honest and long enough to cover a weekend.
 */
const CART_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** A stored item is only usable if it still has a product and a real quantity. */
function isUsableItem(item: any): item is CartItem {
  return (
    item &&
    typeof item === 'object' &&
    item.product &&
    typeof item.product.id === 'string' &&
    typeof item.quantity === 'number' &&
    Number.isFinite(item.quantity) &&
    item.quantity > 0
  );
}

function readStoredCart(): CartItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return [];
    if (typeof parsed.savedAt !== 'number') return [];
    if (Date.now() - parsed.savedAt > CART_MAX_AGE_MS) return [];
    return parsed.items.filter(isUsableItem);
  } catch {
    // Corrupt JSON, a half-written value, or storage blocked in private mode.
    // An empty basket is the right answer to all three; it is never worth
    // failing the app over.
    return [];
  }
}

/**
 * Called on sign-out. Without this, the next person to sign in on a shared or
 * family computer would inherit the previous member's basket -- and on this
 * platform a basket names the nonprofit the purchase would fund.
 */
export function clearStoredCart(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(CART_STORAGE_KEY);
  } catch {
    /* storage unavailable; nothing was stored to begin with */
  }
}

export function useCartStore() {
  // Lazy initial state: read once on mount, not on every render.
  const [cart, setCart] = useState<CartItem[]>(readStoredCart);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (cart.length === 0) {
        window.localStorage.removeItem(CART_STORAGE_KEY);
        return;
      }
      window.localStorage.setItem(
        CART_STORAGE_KEY,
        JSON.stringify({ savedAt: Date.now(), items: cart }),
      );
    } catch {
      // Quota exceeded or private mode. The basket still works for this
      // session; it simply will not survive a refresh, which is where it was
      // before this change.
    }
  }, [cart]);
  // Updated state type to include 'BALANCE' to resolve overlap comparison errors in views
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD'>('CARD');
  const [isCartOpen, setIsCartOpen] = useState(false);

  const addToCart = (product: Product, quantity: number = 1) => {
    // The server has the final say at checkout. This only saves a wasted trip.
    if (product.stock?.soldOut) {
      showToast(`${product.name} is sold out`, 'error');
      return;
    }
    setCart(prev => {
      const existing = prev.find(i => i.product.id === product.id);
      if (existing) {
        showToast(`${product.name} quantity updated`, 'success');
        return prev.map(i => i.product.id === product.id
          ? { ...i, quantity: i.quantity + quantity }
          : i
        );
      }
      showToast(`${product.name} added to basket`, 'success');
      return [...prev, { product, quantity }];
    });
  };

  const removeFromCart = (productId: string) => {
    setCart(prev => {
      const item = prev.find(i => i.product.id === productId);
      if (item) showToast(`${item.product.name} removed from basket`, 'info');
      return prev.filter(i => i.product.id !== productId);
    });
  };

  const updateQuantity = (productId: string, quantity: number) => {
    if (quantity <= 0) {
      removeFromCart(productId);
      return;
    }
    setCart(prev => prev.map(i => i.product.id === productId ? { ...i, quantity } : i));
  };

  return {
    cart,
    setCart,
    paymentMethod,
    setPaymentMethod,
    isCartOpen,
    setIsCartOpen,
    addToCart,
    removeFromCart,
    updateQuantity
  };
}
