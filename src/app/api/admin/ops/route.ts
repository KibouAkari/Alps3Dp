import { NextResponse } from "next/server";
import { z } from "zod";

import { requireAdminFromRequest } from "@/lib/admin-auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { reconcileRecentStripeOrders } from "@/lib/reconcile-stripe-orders";

const schema = z.object({
  action: z.literal("reconcile-stripe-orders"),
  cursor: z.string().min(1).max(128).optional(),
});

export async function POST(request: Request) {
  const admin = await requireAdminFromRequest(request);
  if (!admin) return NextResponse.json({ error: "Nicht autorisiert." }, { status: 401 });

  const rateLimit = await checkRateLimit({
    namespace: "admin-ops",
    identifier: `${admin.id}:${getClientIp(request)}`,
    limit: 10,
    windowMs: 10 * 60 * 1000,
  });
  if (rateLimit.limited) {
    return NextResponse.json({ error: "Zu viele Admin-Operationen. Bitte kurz warten." }, {
      status: 429,
      headers: { "Retry-After": String(rateLimit.retryAfterSeconds) },
    });
  }

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Aktion nicht unterstützt." }, { status: 400 });
  }

  try {
    const reconciled = await reconcileRecentStripeOrders(admin.id, parsed.data.cursor);
    return NextResponse.json({ success: true, reconciled });
  } catch (error) {
    console.error("[admin:ops:reconcile]", error);
    return NextResponse.json({ error: "Zahlungsstatus konnte nicht abgeglichen werden." }, { status: 502 });
  }
}
