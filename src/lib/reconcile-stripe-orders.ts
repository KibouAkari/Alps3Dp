import { db } from "@/lib/db";
import { removeOrderedItemsFromCart } from "@/lib/cart-cleanup";
import { sendOrderEmailsForOrder } from "@/lib/mail";
import { getStripe } from "@/lib/payments";

// Reconcile recent local orders against Stripe when webhook delivery was missed.
export async function reconcileRecentStripeOrders(adminId: string) {
  const admin = await db.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (admin?.role !== "ADMIN") return 0;

  const stripe = getStripe();
  if (!stripe) return 0;

  const orders = await db.order.findMany({
    where: {
      paymentProvider: { in: ["stripe", "stripe-test"] },
      status: "PENDING",
      paymentReference: { not: null },
    },
    orderBy: { createdAt: "asc" },
    take: 20,
    include: { items: { include: { product: true } } },
  });

  let reconciled = 0;
  for (const order of orders) {
    if (!order.paymentReference) continue;

    try {
      const checkout = await stripe.checkout.sessions.retrieve(order.paymentReference);
      const checkoutOrderId = checkout.metadata?.orderId || checkout.client_reference_id;
      if (checkoutOrderId !== order.id || checkout.currency !== "chf" || checkout.amount_total !== order.totalCents) {
        console.error("[admin:stripe:reconcile] Session does not match order", order.id);
        continue;
      }

      if (checkout.payment_status === "paid" && checkout.status === "complete") {
        const updated = await db.$transaction(async (tx) => {
          const result = await tx.order.updateMany({
            where: { id: order.id, status: { in: ["PENDING", "FAILED"] } },
            data: { status: "PAID", paidAt: new Date(), paymentReference: checkout.id },
          });
          if (result.count && order.userId) {
            await removeOrderedItemsFromCart(tx, order.userId, order.items);
          }
          return result;
        });
        if (updated.count === 0) continue;

        reconciled += 1;
        try {
          await sendOrderEmailsForOrder(order);
        } catch (error) {
          console.error("[admin:stripe:reconcile:order-mail]", error);
        }
      } else if (checkout.status === "expired") {
        const updated = await db.order.updateMany({
          where: { id: order.id, status: "PENDING" },
          data: { status: "FAILED" },
        });
        reconciled += updated.count;
      }
    } catch (error) {
      console.error("[admin:stripe:reconcile] Could not retrieve Checkout Session", order.id, error);
    }
  }

  return reconciled;
}
