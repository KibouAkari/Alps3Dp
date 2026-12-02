import { db } from "@/lib/db";
import { removeOrderedItemsFromCart } from "@/lib/cart-cleanup";
import { sendOrderEmailsForOrder } from "@/lib/mail";
import { getStripe } from "@/lib/payments";
import {
  stripeProviderFromCheckoutSessionId,
  stripeProviderFromSecretKey,
} from "@/lib/stripe-payment-mode";

export type StripeReconciliationSummary = {
  checked: number;
  paid: number;
  expired: number;
  classifiedAsTest: number;
  unchanged: number;
  errors: number;
  morePending: boolean;
  nextCursor: string | null;
};

// Reconcile the newest pending/failed Stripe orders against the matching
// Stripe environment. Session ID prefixes prevent live keys from being used
// against test sessions, and a bounded concurrent batch keeps the admin action
// within serverless execution limits.
export async function reconcileRecentStripeOrders(
  adminId: string,
  afterOrderId?: string,
): Promise<StripeReconciliationSummary> {
  const empty: StripeReconciliationSummary = {
    checked: 0,
    paid: 0,
    expired: 0,
    classifiedAsTest: 0,
    unchanged: 0,
    errors: 0,
    morePending: false,
    nextCursor: null,
  };

  const admin = await db.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (admin?.role !== "ADMIN") return empty;

  const stripe = getStripe();
  const activeProvider = stripeProviderFromSecretKey(process.env.STRIPE_SECRET_KEY);
  if (!stripe || !activeProvider) return empty;

  const orders = await db.order.findMany({
    where: {
      OR: [
        {
          paymentProvider: { in: ["stripe", "stripe-test"] },
          status: { in: ["PENDING", "FAILED"] },
          paymentReference: { not: null },
        },
        // Backfill historical test orders in every fulfillment status. This
        // changes classification only and never replays payment side effects.
        {
          paymentProvider: "stripe",
          paymentReference: { startsWith: "cs_test_" },
        },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...(afterOrderId ? { cursor: { id: afterOrderId }, skip: 1 } : {}),
    take: 101,
    select: {
      id: true,
      orderNumber: true,
      userId: true,
      status: true,
      paymentProvider: true,
      paymentReference: true,
      totalCents: true,
      subtotalCents: true,
      shippingCents: true,
      paymentMethod: true,
      customerEmail: true,
      customerName: true,
      shippingAddress1: true,
      shippingAddress2: true,
      shippingZip: true,
      shippingCity: true,
      shippingCountry: true,
      createdAt: true,
      items: {
        select: {
          productId: true,
          quantity: true,
          unitCents: true,
          product: { select: { title: true } },
        },
      },
    },
  });

  const candidates = orders.slice(0, 100);
  const morePending = orders.length > candidates.length;
  const summary = {
    ...empty,
    morePending,
    nextCursor: morePending ? candidates.at(-1)?.id ?? null : null,
  };
  let candidateIndex = 0;

  const reconcileOne = async () => {
    while (candidateIndex < candidates.length) {
      const order = candidates[candidateIndex++];
      const paymentReference = order.paymentReference;
      if (!paymentReference) {
        summary.unchanged += 1;
        continue;
      }

      const sessionProvider = stripeProviderFromCheckoutSessionId(paymentReference);
      if (!sessionProvider) {
        summary.unchanged += 1;
        continue;
      }

      if (order.paymentProvider !== sessionProvider) {
        const classified = await db.order.updateMany({
          where: {
            id: order.id,
            status: order.status,
            paymentProvider: order.paymentProvider,
            paymentReference,
          },
          data: { paymentProvider: sessionProvider },
        });
        if (classified.count === 0) {
          summary.unchanged += 1;
          continue;
        }
        if (sessionProvider === "stripe-test") summary.classifiedAsTest += 1;
      }

      // Only open orders need a Stripe status lookup. Historical fulfilled test
      // orders above are classified without changing status or sending mail.
      if (order.status !== "PENDING" && order.status !== "FAILED") continue;

      // Never send a test Session ID to a live Stripe client or vice versa.
      if (sessionProvider !== activeProvider) {
        summary.unchanged += 1;
        continue;
      }

      summary.checked += 1;
      try {
        const checkout = await stripe.checkout.sessions.retrieve(paymentReference, {
          expand: ["payment_intent.latest_charge"],
        });
        const checkoutOrderId = checkout.metadata?.orderId || checkout.client_reference_id;
        const modeMatches = checkout.livemode === (sessionProvider === "stripe");
        if (
          checkout.id !== paymentReference ||
          checkoutOrderId !== order.id ||
          !modeMatches ||
          checkout.currency !== "chf" ||
          checkout.amount_total !== order.totalCents
        ) {
          console.error("[admin:stripe:reconcile] Session did not match order", {
            orderId: order.id,
            sessionId: checkout.id,
            modeMatches,
            amountMatches: checkout.amount_total === order.totalCents,
          });
          summary.errors += 1;
          continue;
        }

        if (checkout.payment_status === "paid" && checkout.status === "complete") {
          const paymentIntent =
            checkout.payment_intent && typeof checkout.payment_intent !== "string"
              ? checkout.payment_intent
              : null;
          const latestCharge =
            paymentIntent?.latest_charge && typeof paymentIntent.latest_charge !== "string"
              ? paymentIntent.latest_charge
              : null;
          const paidAt = new Date((latestCharge?.created ?? checkout.created) * 1000);

          const updated = await db.$transaction(async (tx) => {
            const result = await tx.order.updateMany({
              where: {
                id: order.id,
                status: { in: ["PENDING", "FAILED"] },
                paymentReference: checkout.id,
                paymentProvider: sessionProvider,
              },
              data: {
                status: "PAID",
                paidAt,
                paymentProvider: sessionProvider,
                paymentReference: checkout.id,
              },
            });
            if (result.count && order.userId && sessionProvider === "stripe") {
              await removeOrderedItemsFromCart(tx, order.userId, order.items);
            }
            return result;
          });

          if (updated.count === 0) {
            summary.unchanged += 1;
            continue;
          }

          summary.paid += 1;
          if (sessionProvider === "stripe-test") continue;
          try {
            await sendOrderEmailsForOrder(order);
          } catch (error) {
            console.error("[admin:stripe:reconcile:order-mail]", {
              orderId: order.id,
              errorType: error instanceof Error ? error.name : "unknown",
            });
          }
        } else if (checkout.status === "expired") {
          const updated = await db.order.updateMany({
            where: {
              id: order.id,
              status: "PENDING",
              paymentReference: checkout.id,
              paymentProvider: sessionProvider,
            },
            data: { status: "FAILED", paymentProvider: sessionProvider },
          });
          summary.expired += updated.count;
          if (!updated.count) summary.unchanged += 1;
        } else {
          summary.unchanged += 1;
        }
      } catch (error) {
        console.error("[admin:stripe:reconcile] Could not retrieve Checkout Session", {
          orderId: order.id,
          errorType: error instanceof Error ? error.name : "unknown",
        });
        summary.errors += 1;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(5, candidates.length) }, () => reconcileOne()));
  return summary;
}
