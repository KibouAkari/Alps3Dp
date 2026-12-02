import { db } from "@/lib/db";
import { hashOpaqueToken } from "@/lib/security";

export async function getSuccessPageOrder(orderId: string, userId: string | null, accessToken?: string) {
  const select = {
    status: true,
    paymentProvider: true,
    paymentReference: true,
    userId: true,
    guestCartId: true,
    items: { select: { productId: true, quantity: true } },
  } as const;

  if (userId) {
    const order = await db.order.findFirst({
      where: { id: orderId, userId },
      select,
    });
    if (order) return order;
  }

  if (!accessToken) return null;
  return db.order.findFirst({
    where: {
      id: orderId,
      userId: null,
      guestAccessTokenHash: hashOpaqueToken(accessToken),
    },
    select,
  });
}
