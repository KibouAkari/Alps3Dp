import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/lib/db";
import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";

const mergeSchema = z.object({
  items: z.array(z.object({
    productId: z.string().min(1),
    quantity: z.number().int().positive().max(20),
  })).max(100),
});

export async function PUT(request: Request) {
  const user = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  if (!user) return NextResponse.json({ error: "Bitte zuerst einloggen." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = mergeSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Ungueltiger Warenkorb." }, { status: 400 });

  const quantities = new Map<string, number>();
  for (const item of parsed.data.items) {
    quantities.set(item.productId, Math.min(20, (quantities.get(item.productId) || 0) + item.quantity));
  }
  const productIds = [...quantities.keys()];
  const availableCount = productIds.length === 0 ? 0 : await db.product.count({
    where: { id: { in: productIds }, isHidden: false, deletedAt: null },
  });
  if (availableCount !== productIds.length) {
    return NextResponse.json({ error: "Ein Produkt ist nicht mehr verfügbar." }, { status: 400 });
  }

  await db.$transaction(async (tx) => {
    const cart = await tx.cart.upsert({ where: { userId: user.id }, create: { userId: user.id }, update: {} });
    for (const [productId, quantity] of quantities) {
      await tx.$executeRaw`
        INSERT INTO "CartItem" ("id", "cartId", "productId", "quantity", "createdAt", "updatedAt")
        VALUES (${randomUUID()}, ${cart.id}, ${productId}, ${quantity}, NOW(), NOW())
        ON CONFLICT ("cartId", "productId") DO UPDATE SET
          "quantity" = LEAST("CartItem"."quantity" + EXCLUDED."quantity", 20),
          "updatedAt" = NOW()
      `;
    }
  });

  return NextResponse.json({ success: true });
}
