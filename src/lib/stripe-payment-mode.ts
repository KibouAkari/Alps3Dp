import type { Prisma } from "@prisma/client";

export type StripePaymentProvider = "stripe" | "stripe-test";

export function stripeProviderFromSecretKey(
  secretKey: string | null | undefined,
): StripePaymentProvider | null {
  const key = secretKey?.trim();
  if (key?.startsWith("sk_live_")) return "stripe";
  if (key?.startsWith("sk_test_")) return "stripe-test";
  return null;
}

export function stripeProviderFromCheckoutSessionId(
  sessionId: string | null | undefined,
): StripePaymentProvider | null {
  if (sessionId?.startsWith("cs_live_")) return "stripe";
  if (sessionId?.startsWith("cs_test_")) return "stripe-test";
  return null;
}


// Session IDs are the reliable source for excluding legacy test checkouts
// before the admin reconciliation has backfilled their paymentProvider.
export const liveStripeOrderFilter: Prisma.OrderWhereInput = {
  paymentProvider: "stripe",
  OR: [
    { paymentReference: null },
    { paymentReference: { not: { startsWith: "cs_test_" } } },
  ],
};
