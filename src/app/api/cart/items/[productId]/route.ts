import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/lib/db";
import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";

// Updates or removes a single cart line. Setting quantity to 0 deletes it.
const updateSchema = z.object({
  quantity: z.number().int().nonnegative().max(20),
});


async function getCartId(userId: string) {
  const cart = await db.cart.findUnique({ where: { userId } });
  return cart?.id;
}

export async function PATCH(request: Request, { params }: { params: Promise<{ productId: string }> }) {
  const user = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  if (!user) {
    return NextResponse.json({ error: "Bitte zuerst einloggen." }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Ungueltige Menge." }, { status: 400 });
  }

  const cartId = await getCartId(user.id);
  if (!cartId) {
    return NextResponse.json({ success: true });
  }

  const { productId } = await params;

  if (parsed.data.quantity === 0) {
    await db.cartItem.deleteMany({ where: { cartId, productId } });
    return NextResponse.json({ success: true });
  }

  const product = await db.product.findFirst({ where: { id: productId, isHidden: false, deletedAt: null }, select: { id: true } });
  if (!product) return NextResponse.json({ error: "Produkt ist nicht verfügbar." }, { status: 404 });

  try {
    await db.cartItem.upsert({
      where: { cartId_productId: { cartId, productId } },
      create: { cartId, productId, quantity: parsed.data.quantity },
      update: { quantity: parsed.data.quantity },
    });
  } catch {
    return NextResponse.json({ error: "Produkt konnte nicht in den Warenkorb gelegt werden." }, { status: 400 });
  }

  return NextResponse.json({ success: true });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ productId: string }> }) {
  const user = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  if (!user) {
    return NextResponse.json({ error: "Bitte zuerst einloggen." }, { status: 401 });
  }

  const cartId = await getCartId(user.id);
  if (!cartId) {
    return NextResponse.json({ success: true });
  }

  const { productId } = await params;
  await db.cartItem.deleteMany({ where: { cartId, productId } });
  return NextResponse.json({ success: true });
}
