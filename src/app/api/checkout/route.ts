import { NextResponse } from "next/server";
import { z } from "zod";

import { getAppBaseUrl } from "@/lib/app-url";
import { db } from "@/lib/db";
import { getStripe } from "@/lib/payments";
import { stripeProviderFromSecretKey } from "@/lib/stripe-payment-mode";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { createOpaqueToken, hashOpaqueToken } from "@/lib/security";
import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";
import { getShippingCents } from "@/lib/site-settings";

// Creates the order record and a card-only Stripe Checkout
// Session. Supports both signed-in customers (cart lives in the database) and
// anonymous guests (cart lives in the browser and is sent with the request).
// Orders only become PAID once the Stripe webhook confirms payment — see
// src/app/api/webhooks/payment/route.ts.
const guestItemSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().min(1).max(20),
});

const checkoutSchema = z.object({
  guestItems: z.array(guestItemSchema).max(100).optional(),
  guestCartId: z.string().uuid().optional(),
  addressId: z.string().optional(),
  firstName: z.string().min(1).optional(),
  lastName: z.string().min(1).optional(),
  address1: z.string().min(4).optional(),
  address2: z.string().optional(),
  zip: z.string().min(2).optional(),
  city: z.string().min(2).optional(),
  country: z.string().min(2).max(2).default("CH").optional(),
  email: z.string().email(),
  paymentMethod: z.literal("CARD"),
  savedPaymentMethodId: z.string().optional(),
});

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const ipRateLimit = await checkRateLimit({
    namespace: "checkout-ip",
    identifier: ip,
    limit: 12,
    windowMs: 10 * 60 * 1000,
  });
  if (ipRateLimit.limited) {
    return NextResponse.json(
      { error: "Zu viele Checkout-Versuche. Bitte kurz warten." },
      {
        status: 429,
        headers: { "Retry-After": String(ipRateLimit.retryAfterSeconds) },
      },
    );
  }

  const sessionUser = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  const isGuest = !sessionUser;

  // Per-user rate limit for logged-in users
  if (!isGuest) {
    const userRateLimit = await checkRateLimit({
      namespace: "checkout-user",
      identifier: sessionUser!.id,
      limit: 8,
      windowMs: 10 * 60 * 1000,
    });
    if (userRateLimit.limited) {
      return NextResponse.json(
        { error: "Zu viele Checkout-Versuche. Bitte kurz warten." },
        {
          status: 429,
          headers: { "Retry-After": String(userRateLimit.retryAfterSeconds) },
        },
      );
    }
  }

  const body = await request.json().catch(() => null);
  const parsed = checkoutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Bitte alle Pflichtfelder korrekt ausfüllen." }, { status: 400 });
  }
  if (isGuest && !parsed.data.guestCartId) {
    return NextResponse.json({ error: "Der Gastwarenkorb konnte nicht bestätigt werden." }, { status: 400 });
  }

  if (!isGuest) {
    const account = await db.user.findUnique({ where: { id: sessionUser!.id }, select: { emailVerifiedAt: true } });
    if (!account?.emailVerifiedAt) {
      return NextResponse.json({ error: "Bitte bestätige zuerst deine E-Mail-Adresse." }, { status: 403 });
    }
  }

  // Resolve address
  let addressData = { firstName: "", lastName: "", address1: "", address2: "", zip: "", city: "", country: "CH" };

  if (!isGuest && parsed.data.addressId) {
    const saved = await db.userAddress.findUnique({ where: { id: parsed.data.addressId } });
    if (!saved || saved.userId !== sessionUser!.id) {
      return NextResponse.json({ error: "Adresse nicht gefunden." }, { status: 404 });
    }
    addressData = {
      firstName: saved.firstName,
      lastName: saved.lastName,
      address1: saved.street,
      address2: "",
      zip: saved.zipCode,
      city: saved.city,
      country: saved.country,
    };
  } else {
    if (!parsed.data.firstName || !parsed.data.lastName || !parsed.data.address1 || !parsed.data.zip || !parsed.data.city) {
      return NextResponse.json({ error: "Adresse erforderlich." }, { status: 400 });
    }
    addressData = {
      firstName: parsed.data.firstName,
      lastName: parsed.data.lastName,
      address1: parsed.data.address1,
      address2: parsed.data.address2 || "",
      zip: parsed.data.zip,
      city: parsed.data.city,
      country: parsed.data.country || "CH",
    };
  }

  // Resolve cart items
  type CartLine = { productId: string; quantity: number; unitCents: number; title: string };
  let cartLines: CartLine[] = [];

  if (isGuest) {
    // Guest: items come from request body
    const guestItems = parsed.data.guestItems;
    if (!guestItems || guestItems.length === 0) {
      return NextResponse.json({ error: "Warenkorb ist leer." }, { status: 400 });
    }
    const quantities = new Map<string, number>();
    for (const item of guestItems) quantities.set(item.productId, (quantities.get(item.productId) || 0) + item.quantity);
    if ([...quantities.values()].some((quantity) => quantity > 20)) {
      return NextResponse.json({ error: "Maximal 20 Stück pro Produkt erlaubt." }, { status: 400 });
    }
    const productIds = [...quantities.keys()];
    const products = await db.product.findMany({
      where: { id: { in: productIds }, isHidden: false, deletedAt: null },
      select: { id: true, title: true, priceCents: true, salePriceCents: true },
    });
    for (const [productId, quantity] of quantities) {
      const product = products.find((p) => p.id === productId);
      if (!product) {
        return NextResponse.json({ error: "Ein Produkt im Warenkorb ist nicht verfügbar." }, { status: 400 });
      }
      cartLines.push({
        productId: product.id,
        quantity,
        unitCents: product.salePriceCents ?? product.priceCents,
        title: product.title,
      });
    }
  } else {
    // Logged-in: use DB cart
    const cart = await db.cart.findUnique({
      where: { userId: sessionUser!.id },
      include: { items: { include: { product: true } } },
    });
    const availableItems = (cart?.items || []).filter((item) => !item.product.isHidden && !item.product.deletedAt);
    if (!cart || availableItems.length === 0) {
      return NextResponse.json({ error: "Warenkorb ist leer." }, { status: 400 });
    }
    if (availableItems.some((item) => item.quantity > 20)) {
      return NextResponse.json({ error: "Maximal 20 Stück pro Produkt erlaubt." }, { status: 400 });
    }
    cartLines = availableItems.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
      unitCents: item.product.salePriceCents ?? item.product.priceCents,
      title: item.product.title,
    }));
  }

  if (cartLines.some((line) => line.quantity > 20)) {
    return NextResponse.json({ error: "Maximal 20 Stück pro Produkt erlaubt." }, { status: 400 });
  }

  const subtotalCents = cartLines.reduce((sum, line) => sum + line.unitCents * line.quantity, 0);
  const shippingCents = await getShippingCents();
  const totalCents = subtotalCents + shippingCents;
  if (!Number.isSafeInteger(totalCents) || totalCents > 1_000_000_000) {
    return NextResponse.json({ error: "Der Bestellbetrag ist zu hoch." }, { status: 400 });
  }

  // For logged-in: validate savedPaymentMethodId
  if (!isGuest && parsed.data.savedPaymentMethodId) {
    const savedMethod = await db.savedPaymentMethod.findUnique({
      where: { id: parsed.data.savedPaymentMethodId },
      select: { id: true, userId: true },
    });
    if (!savedMethod || savedMethod.userId !== sessionUser!.id) {
      return NextResponse.json({ error: "Zahlungsart nicht gefunden." }, { status: 404 });
    }
  }

  const orderUserId = sessionUser?.id || null;
  const guestAccessToken = isGuest ? createOpaqueToken() : null;

  const order = await db.order.create({
    data: {
      userId: orderUserId,
      guestCartId: isGuest ? parsed.data.guestCartId : null,
      guestAccessTokenHash: guestAccessToken ? hashOpaqueToken(guestAccessToken) : null,
      status: "PENDING",
      subtotalCents,
      shippingCents,
      totalCents,
      paymentProvider: stripeProviderFromSecretKey(process.env.STRIPE_SECRET_KEY) ?? "stripe",
      paymentMethod: parsed.data.paymentMethod,
      savedPaymentMethodId: !isGuest ? (parsed.data.savedPaymentMethodId || null) : null,
      customerEmail: parsed.data.email,
      customerName: `${addressData.firstName} ${addressData.lastName}`,
      shippingAddress1: addressData.address1,
      shippingAddress2: addressData.address2 || null,
      shippingZip: addressData.zip,
      shippingCity: addressData.city,
      shippingCountry: addressData.country,
      items: {
        create: cartLines.map((line) => ({
          productId: line.productId,
          quantity: line.quantity,
          unitCents: line.unitCents,
        })),
      },
    },
    include: { items: { include: { product: true } } },
  });

  const appUrl = getAppBaseUrl(request);

  const paymentMethodTypes: ["card"] = ["card"];

  try {
    const stripe = getStripe();
    if (!stripe) {
      await db.order.update({ where: { id: order.id }, data: { status: "FAILED" } });
      return NextResponse.json(
        { error: "Die Zahlungsfunktion ist vorübergehend nicht verfügbar." },
        { status: 503 },
      );
    }

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      currency: "chf",
      payment_method_types: paymentMethodTypes,
      customer_email: order.customerEmail,
      client_reference_id: order.id,
      metadata: { orderId: order.id, ...(orderUserId ? { userId: orderUserId } : {}) },
      success_url: `${appUrl}/success?order=${order.id}${guestAccessToken ? `&access=${guestAccessToken}` : ""}`,
      cancel_url: `${appUrl}/failed?order=${order.id}`,
      line_items: [
        ...order.items.map((item) => ({
          quantity: item.quantity,
          price_data: {
            currency: "chf",
            unit_amount: item.unitCents,
            product_data: { name: item.product.title },
          },
        })),
        ...(shippingCents > 0
          ? [{ quantity: 1, price_data: { currency: "chf", unit_amount: shippingCents, product_data: { name: "Lieferkosten" } } }]
          : []),
      ],
    });

    await db.order.update({ where: { id: order.id }, data: { paymentReference: session.id } });

    return NextResponse.json({ checkoutUrl: session.url, orderId: order.id });
  } catch (error) {
    console.error("[checkout:stripe] Checkout creation failed", {
      errorType: error instanceof Error ? error.name : "unknown",
    });
    await db.order.updateMany({
      where: { id: order.id, status: "PENDING" },
      data: { status: "FAILED" },
    });
    return NextResponse.json(
      { error: "Zahlung konnte nicht gestartet werden. Bitte versuche es später erneut.", code: "STRIPE_CHECKOUT_FAILED" },
      { status: 502 },
    );
  }
}
