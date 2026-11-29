// Client-side cart storage for shoppers who are not signed in. Mirrors the shape
// of the database-backed cart so checkout can accept either source interchangeably.
export type GuestCartItem = {
  productId: string;
  quantity: number;
};

export const GUEST_CART_STORAGE_KEY = "alps3dp.guest-cart";
const STORAGE_KEY = GUEST_CART_STORAGE_KEY;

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
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  window.dispatchEvent(new Event("cart:updated"));
}

export function clearGuestCart(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new Event("cart:updated"));
}

export async function mergeGuestCartIntoAccount(): Promise<void> {
  const guestItems = getGuestCart();
  if (!guestItems.length) return;
  try {
    const currentResponse = await fetch("/api/cart", { credentials: "include", cache: "no-store" });
    if (!currentResponse.ok) return;
    const current = await currentResponse.json() as { items?: Array<{ productId: string; quantity: number }> };
    const quantities = new Map<string, number>();
    for (const item of current.items || []) quantities.set(item.productId, item.quantity);
    for (const item of guestItems) quantities.set(item.productId, Math.min(20, (quantities.get(item.productId) || 0) + item.quantity));
    const response = await fetch("/api/cart", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ items: [...quantities].map(([productId, quantity]) => ({ productId, quantity })) }),
    });
    if (response.ok) clearGuestCart();
  } catch {
    // Keep the local cart if the merge cannot be completed; it can be retried.
  }
}
