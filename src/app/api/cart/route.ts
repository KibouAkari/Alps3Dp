import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/lib/db";
import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";

// Database-backed cart for signed-in users. Anonymous shoppers use the
// browser-only cart in src/lib/guest-cart.ts instead — GET simply returns an
// empty list when there's no session, so callers can treat both the same way.
const updateCartSchema = z.object({
  items: z.array(
    z.object({
      productId: z.string().min(1),
      quantity: z.number().int().nonnegative().max(20),
    }),
  ),
});


async function getAuthedUser(request: Request) {
  return getSessionUserFromToken(getSessionTokenFromRequest(request));
}

export async function GET(request: Request) {
  const user = await getAuthedUser(request);
  if (!user) {
    return NextResponse.json({ items: [] });
  }

  const cart = await db.cart.findUnique({
    where: { userId: user.id },
    include: {
      items: {
        where: { product: { isHidden: false, deletedAt: null } },
        include: {
          product: {
            include: {
              images: true,
              category: true,
            },
          },
        },
      },
    },
  });

  const items = (cart?.items || []).map((entry: {
    productId: string;
    quantity: number;
    product: {
      id: string;
      slug: string;
      title: string;
      description: string;
      category: { name: string } | null;
      priceCents: number;
      salePriceCents: number | null;
      images: Array<{ sortOrder: number; url: string }>;
    };
  }) => ({
    productId: entry.productId,
    quantity: entry.quantity,
    product: {
      id: entry.product.id,
      slug: entry.product.slug,
      title: entry.product.title,
      description: entry.product.description,
      category: entry.product.category?.name || "Unkategorisiert",
      priceCents: entry.product.priceCents,
      salePriceCents: entry.product.salePriceCents,
      images: entry.product.images
        .sort((a: { sortOrder: number }, b: { sortOrder: number }) => a.sortOrder - b.sortOrder)
        .map((image: { url: string }) => image.url),
    },
  }));

  return NextResponse.json({ items });
}

export async function PUT(request: Request) {
  const user = await getAuthedUser(request);
  if (!user) {
    return NextResponse.json({ error: "Bitte zuerst einloggen." }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = updateCartSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Ungueltiger Warenkorb." }, { status: 400 });
  }

  const combined = new Map<string, number>();
  for (const item of parsed.data.items) {
    if (item.quantity > 0) combined.set(item.productId, (combined.get(item.productId) || 0) + item.quantity);
  }
  if ([...combined.values()].some((quantity) => quantity > 20)) {
    return NextResponse.json({ error: "Maximal 20 Stück pro Produkt erlaubt." }, { status: 400 });
  }
  const productIds = [...combined.keys()];
  const availableCount = productIds.length === 0 ? 0 : await db.product.count({
    where: { id: { in: productIds }, isHidden: false, deletedAt: null },
  });
  if (availableCount !== productIds.length) {
    return NextResponse.json({ error: "Ein Produkt ist nicht mehr verfügbar." }, { status: 400 });
  }

  await db.$transaction(async (tx) => {
    const cart = await tx.cart.upsert({ where: { userId: user.id }, create: { userId: user.id }, update: {} });
    await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    if (productIds.length) await tx.cartItem.createMany({
      data: [...combined].map(([productId, quantity]) => ({ cartId: cart.id, productId, quantity })),
    });
  });

  return NextResponse.json({ success: true });
}
