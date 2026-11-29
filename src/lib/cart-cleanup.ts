import { db } from "@/lib/db";

export async function removeOrderedItemsFromCart(
  userId: string,
  items: Array<{ productId: string; quantity: number }>,
) {
  const quantities = new Map<string, number>();
  for (const item of items) {
    quantities.set(item.productId, (quantities.get(item.productId) || 0) + item.quantity);
  }
  if (quantities.size === 0) return;

  await db.$transaction(async (tx) => {
    const cart = await tx.cart.findUnique({ where: { userId }, select: { id: true } });
    if (!cart) return;

    for (const [productId, quantity] of quantities) {
      const [current] = await tx.$queryRaw<Array<{ id: string; quantity: number }>>`
        SELECT "id", "quantity" FROM "CartItem"
        WHERE "cartId" = ${cart.id} AND "productId" = ${productId}
        FOR UPDATE
      `;
      if (!current) continue;

      if (current.quantity > quantity) {
        await tx.cartItem.updateMany({
          where: { id: current.id, quantity: { gt: quantity } },
          data: { quantity: { decrement: quantity } },
        });
      } else {
        await tx.cartItem.deleteMany({
          where: { id: current.id, quantity: { lte: quantity } },
        });
      }
    }
  });
}
