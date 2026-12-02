import { NextResponse } from "next/server";
import Stripe from "stripe";

import { removeOrderedItemsFromCart } from "@/lib/cart-cleanup";
import { db } from "@/lib/db";
import { sendOrderEmailsForOrder } from "@/lib/mail";
import { getStripe } from "@/lib/payments";
import { stripeProviderFromCheckoutSessionId } from "@/lib/stripe-payment-mode";

// Stripe's source of truth for payment outcomes. This is the only place an
// order is marked PAID — the checkout route only ever creates it as PENDING.
// Every code path re-derives trust from the verified Stripe event instead of
// trusting the client, and updates are idempotent so retried webhook
// deliveries can't apply side effects (like sending emails) twice.
export async function POST(request: Request) {
  const stripe = getStripe();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!stripe || !webhookSecret) {
    return NextResponse.json({ error: "Webhook not configured." }, { status: 400 });
  }

  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  const body = await request.text();
  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    const sessionProvider = stripeProviderFromCheckoutSessionId(session.id);
    if (!sessionProvider || (sessionProvider === "stripe") !== event.livemode || session.livemode !== event.livemode) {
      console.error("[webhook:payment:mode-mismatch]", { sessionId: session.id });
      return NextResponse.json({ received: true, ignored: "mode-mismatch" });
    }
    const orderId = session.metadata?.orderId || session.client_reference_id;

    if (orderId) {
      // Ignore events for sessions that haven't actually completed payment yet
      // (e.g. an async payment method still pending).
      if (session.payment_status !== "paid") {
        return NextResponse.json({ received: true, ignored: "payment-not-paid" });
      }

      const existingOrder = await db.order.findUnique({
        where: { id: orderId },
        select: { id: true, totalCents: true, paymentReference: true, paymentProvider: true },
      });

      if (!existingOrder) {
        return NextResponse.json({ received: true, ignored: "order-not-found" });
      }

      // Defense in depth: reject anything that doesn't match what we charged
      // for, in case a session were ever tampered with or replayed.
      if (session.currency !== "chf") {
        return NextResponse.json({ received: true, ignored: "currency-mismatch" });
      }

      if (session.amount_total !== existingOrder.totalCents) {
        console.error("[webhook:payment:amount-mismatch]", {
          orderId,
          sessionId: session.id,
          expectedCents: existingOrder.totalCents,
          receivedCents: session.amount_total,
        });
        return NextResponse.json({ received: true, ignored: "amount-mismatch" });
      }

      if (!existingOrder.paymentReference && existingOrder.paymentProvider !== sessionProvider) {
        console.error("[webhook:payment:provider-mismatch]", {
          orderId,
          expectedProvider: existingOrder.paymentProvider,
          receivedProvider: sessionProvider,
        });
        return NextResponse.json({ received: true, ignored: "provider-mismatch" });
      }

      if (existingOrder.paymentReference && existingOrder.paymentReference !== session.id) {
        console.error("[webhook:payment:session-mismatch]", {
          orderId,
          expectedSessionId: existingOrder.paymentReference,
          receivedSessionId: session.id,
        });
        return NextResponse.json({ received: true, ignored: "session-mismatch" });
      }

      // Conditioning the update on the current status makes this handler safe
      // to run more than once for the same event (Stripe retries webhooks).
      const order = await db.$transaction(async (tx) => {
        const updateResult = await tx.order.updateMany({
          where: {
            id: orderId,
            status: {
              in: ["PENDING", "FAILED"],
            },
            OR: [{ paymentReference: session.id }, { paymentReference: null, paymentProvider: sessionProvider }],
          },
          data: {
            status: "PAID",
            paidAt: new Date(event.created * 1000),
            paymentProvider: sessionProvider,
            paymentReference: session.id,
          },
        });

        if (updateResult.count === 0) {
          return null;
        }

        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: {
            id: true,
            orderNumber: true,
            userId: true,
            customerEmail: true,
            customerName: true,
            totalCents: true,
            subtotalCents: true,
            shippingCents: true,
            paymentMethod: true,
            createdAt: true,
            shippingAddress1: true,
            shippingAddress2: true,
            shippingZip: true,
            shippingCity: true,
            shippingCountry: true,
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

        if (sessionProvider === "stripe" && order?.userId) {
          await removeOrderedItemsFromCart(tx, order.userId, order.items);
        }
        return order;
      });

      if (!order) {
        return NextResponse.json({ received: true, deduplicated: true });
      }

      // Test-mode payments are retained and labeled for QA, but must never
      // consume a live cart or send production order mail.
      if (sessionProvider === "stripe-test") {
        return NextResponse.json({ received: true, testOrder: true });
      }

      // Order is already marked PAID above; a mail failure must not make
      // Stripe retry the webhook (retries are deduplicated via updateResult.count).
      try {
        await sendOrderEmailsForOrder(order);
      } catch (error) {
        console.error("[webhook:payment:order-mail]", error);
      }
    }
  }

  if (event.type === "checkout.session.expired") {
    const session = event.data.object as Stripe.Checkout.Session;
    const sessionProvider = stripeProviderFromCheckoutSessionId(session.id);
    if (!sessionProvider || (sessionProvider === "stripe") !== event.livemode || session.livemode !== event.livemode) {
      console.error("[webhook:payment:mode-mismatch]", { sessionId: session.id });
      return NextResponse.json({ received: true, ignored: "mode-mismatch" });
    }
    const orderId = session.metadata?.orderId || session.client_reference_id;

    if (orderId) {
      await db.order.updateMany({
        where: {
          id: orderId,
          status: "PENDING",
          OR: [{ paymentReference: session.id }, { paymentReference: null, paymentProvider: sessionProvider }],
        },
        data: { status: "FAILED", paymentProvider: sessionProvider },
      });
    }
  }

  return NextResponse.json({ received: true });
}
