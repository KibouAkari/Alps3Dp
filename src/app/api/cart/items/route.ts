import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/lib/db";
import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";

// Adds a single product to the signed-in user's cart, creating the cart row
// on first use and merging quantities if the product is already present.
const addItemSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().positive().max(20).default(1),
});


export async function POST(request: Request) {
  const user = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  if (!user) {
    return NextResponse.json({ error: "Bitte zuerst einloggen." }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = addItemSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Ungueltige Eingaben." }, { status: 400 });
  }

  const cart = await db.cart.upsert({ where: { userId: user.id }, create: { userId: user.id }, update: {} });

  const product = await db.product.findUnique({ where: { id: parsed.data.productId } });
  if (!product || product.isHidden || product.deletedAt) {
    return NextResponse.json({ error: "Produkt nicht gefunden." }, { status: 404 });
  }

  try {
    await db.cartItem.create({
      data: {
        cartId: cart.id,
        productId: parsed.data.productId,
        quantity: parsed.data.quantity,
      },
    });
  } catch {
    const existing = await db.cartItem.findUnique({
      where: { cartId_productId: { cartId: cart.id, productId: parsed.data.productId } },
    });
    if (!existing || existing.quantity + parsed.data.quantity > 20) {
      return NextResponse.json({ error: "Maximal 20 Stück pro Produkt erlaubt." }, { status: 400 });
    }
    await db.cartItem.update({ where: { id: existing.id }, data: { quantity: existing.quantity + parsed.data.quantity } });
  }

  return NextResponse.json({ success: true });
}
