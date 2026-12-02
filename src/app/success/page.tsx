import { PaymentResult } from "@/components/payment-result";
import { getSuccessPageOrder } from "@/lib/success-order";
import { getSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function SuccessPage({ searchParams }: { searchParams: Promise<{ order?: string; access?: string }> }) {
  const { order: orderId, access } = await searchParams;
  const user = await getSessionUser();
  const order = orderId
    ? await getSuccessPageOrder(orderId, user?.id || null, access && /^[a-f0-9]{64}$/.test(access) ? access : undefined)
    : null;
  const isTestOrder = Boolean(order && (order.paymentProvider === "stripe-test" || order.paymentReference?.startsWith("cs_test_")));
  const variant = order?.status === "PAID" || order?.status === "SHIPPED" || order?.status === "DELIVERED"
    ? "success"
    : order?.status === "PENDING"
      ? "pending"
      : "failed";
  return (
    <PaymentResult
      variant={variant}
      orderId={order ? orderId : undefined}
      guestCartId={!order?.userId && !isTestOrder ? order?.guestCartId || undefined : undefined}
      orderedItems={order?.items || []}
    />
  );
}
