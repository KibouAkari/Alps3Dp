// Client-side cart storage for shoppers who are not signed in. Mirrors the shape
// of the database-backed cart so checkout can accept either source interchangeably.
export type GuestCartItem = {
  productId: string;
  quantity: number;
};

export const GUEST_CART_STORAGE_KEY = "alps3dp.guest-cart";
export const GUEST_CART_ID_STORAGE_KEY = "alps3dp.guest-cart-id";
const STORAGE_KEY = GUEST_CART_STORAGE_KEY;
const PROCESSED_ORDERS_STORAGE_KEY = "alps3dp.guest-cart-processed-orders";

export function getGuestCart(): GuestCartItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is GuestCartItem =>
        typeof item === "object" &&
        item !== null &&
        typeof item.productId === "string" &&
        typeof item.quantity === "number",
    );
  } catch {
    return [];
  }
}

export function addToGuestCart(productId: string, quantity = 1): void {
  const items = getGuestCart();
  const existing = items.find((item) => item.productId === productId);
  if (existing) {
    existing.quantity += quantity;
  } else {
    items.push({ productId, quantity });
  }
  saveGuestCart(items);
}

function readGuestCartId() {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(GUEST_CART_ID_STORAGE_KEY);
}

export function getGuestCartId() {
  if (typeof window === "undefined") return "";
  let id = readGuestCartId();
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(GUEST_CART_ID_STORAGE_KEY, id);
    localStorage.removeItem(PROCESSED_ORDERS_STORAGE_KEY);
  }
  return id;
}

export function saveGuestCart(items: GuestCartItem[], invalidateSnapshot = false) {
  if (typeof window === "undefined") return;
  const previous = getGuestCart();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  if (items.length === 0) {
    localStorage.removeItem(GUEST_CART_ID_STORAGE_KEY);
    localStorage.removeItem(PROCESSED_ORDERS_STORAGE_KEY);
  } else if (previous.length === 0 || invalidateSnapshot) {
    localStorage.setItem(GUEST_CART_ID_STORAGE_KEY, crypto.randomUUID());
    localStorage.removeItem(PROCESSED_ORDERS_STORAGE_KEY);
  } else {
    getGuestCartId();
  }
  window.dispatchEvent(new Event("cart:updated"));
}

export function clearGuestCart(expectedCartId?: string): void {
  if (typeof window === "undefined") return;
  if (expectedCartId && readGuestCartId() !== expectedCartId) return;
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(GUEST_CART_ID_STORAGE_KEY);
  localStorage.removeItem(PROCESSED_ORDERS_STORAGE_KEY);
  window.dispatchEvent(new Event("cart:updated"));
}

export function removeGuestCartSnapshot(cartId: string, snapshot: GuestCartItem[], invalidateSnapshot = false) {
  if (typeof window === "undefined" || readGuestCartId() !== cartId) return;
  const quantities = new Map(snapshot.map((item) => [item.productId, item.quantity]));
  const remaining = getGuestCart()
    .map((item) => ({ ...item, quantity: Math.max(0, item.quantity - (quantities.get(item.productId) || 0)) }))
    .filter((item) => item.quantity > 0);
  saveGuestCart(remaining, invalidateSnapshot);
}

export function consumeGuestCartOrder(orderId: string, cartId: string, orderedItems: GuestCartItem[]) {
  if (typeof window === "undefined" || !orderId || !cartId || readGuestCartId() !== cartId) return;
  let processed: string[] = [];
  try {
    const raw = localStorage.getItem(PROCESSED_ORDERS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) processed = parsed.filter((id): id is string => typeof id === "string");
  } catch {
    processed = [];
  }
  if (processed.includes(orderId)) return;
  localStorage.setItem(PROCESSED_ORDERS_STORAGE_KEY, JSON.stringify([...processed, orderId]));
  removeGuestCartSnapshot(cartId, orderedItems);
}

export async function mergeGuestCartIntoAccount(): Promise<void> {
  const cartId = getGuestCartId();
  const guestItems = getGuestCart();
  if (!guestItems.length) return;
  try {
    const response = await fetch("/api/cart/merge", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ items: guestItems }),
    });
    if (response.ok) removeGuestCartSnapshot(cartId, guestItems, true);
  } catch {
    // Keep the local cart if the merge cannot be completed; it can be retried.
  }
}
