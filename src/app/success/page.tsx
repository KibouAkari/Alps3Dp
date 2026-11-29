import { PaymentResult } from "@/components/payment-result";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function SuccessPage({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  const { order: orderId } = await searchParams;
  const order = orderId ? await db.order.findUnique({
    where: { id: orderId },
    select: { status: true, userId: true, guestCartId: true, items: { select: { productId: true, quantity: true } } },
  }) : null;
  const variant = order?.status === "PAID" || order?.status === "SHIPPED"
    ? "success"
    : order?.status === "PENDING"
      ? "pending"
      : "failed";
  return (
    <PaymentResult
      variant={variant}
      orderId={orderId}
      guestCartId={!order?.userId ? order?.guestCartId || undefined : undefined}
      orderedItems={order?.items || []}
    />
  );
}
