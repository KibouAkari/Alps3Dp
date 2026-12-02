import { NextResponse } from "next/server";
import { z } from "zod";

import { requireAdminFromRequest } from "@/lib/admin-auth";
import { db } from "@/lib/db";

const schema = z.object({ status: z.enum(["SHIPPED", "DELIVERED"]) });

export async function PATCH(request: Request, context: { params: Promise<{ orderId: string }> }) {
  const admin = await requireAdminFromRequest(request);
  if (!admin) return NextResponse.json({ error: "Nicht autorisiert." }, { status: 401 });

  const { orderId } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Ungültiger Bestellstatus." }, { status: 400 });

  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { id: true, status: true, paymentProvider: true, paymentReference: true },
  });
  if (!order) return NextResponse.json({ error: "Bestellung nicht gefunden." }, { status: 404 });
  if (order.paymentProvider !== "stripe" || order.paymentReference?.startsWith("cs_test_")) {
    return NextResponse.json({ error: "Testbestellungen können nicht als versendet markiert werden." }, { status: 409 });
  }

  const allowed =
    (order.status === "PAID" && parsed.data.status === "SHIPPED") ||
    (order.status === "SHIPPED" && parsed.data.status === "DELIVERED");
  if (!allowed) {
    return NextResponse.json({ error: "Dieser Statuswechsel ist für die Bestellung nicht erlaubt." }, { status: 409 });
  }

  let updated;
  try {
    updated = await db.order.updateMany({
      where: {
        id: order.id,
        status: order.status,
        paymentProvider: "stripe",
        OR: [{ paymentReference: null }, { paymentReference: { not: { startsWith: "cs_test_" } } }],
      },
      data: { status: parsed.data.status },
    });
  } catch (error) {
    console.error("[admin:order-status] Could not update order status", error);
    return NextResponse.json(
      { error: "Bestellstatus konnte nicht gespeichert werden. Prüfe, ob die Datenbankmigrationen aktuell sind." },
      { status: 503 },
    );
  }
  if (updated.count !== 1) {
    return NextResponse.json({ error: "Die Bestellung wurde zwischenzeitlich geändert. Bitte aktualisieren." }, { status: 409 });
  }

  return NextResponse.json({ success: true, status: parsed.data.status });
}
