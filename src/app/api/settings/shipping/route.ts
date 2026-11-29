import { NextResponse } from "next/server";
import { z } from "zod";

import { getShippingCents, setShippingCents } from "@/lib/site-settings";
import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";

// The flat shipping fee shown at checkout. Reading is public (the storefront
// needs it to compute totals); only admins may change it.
const schema = z.object({
  shippingCents: z.number().int().nonnegative(),
});


export async function GET() {
  return NextResponse.json({ shippingCents: await getShippingCents() });
}

export async function PATCH(request: Request) {
  const user = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  if (!user || user.role !== "ADMIN") {
    return NextResponse.json({ error: "Nicht autorisiert." }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: "Ungueltiger Versandbetrag." }, { status: 400 });
  }

  const shippingCents = await setShippingCents(parsed.data.shippingCents);
  return NextResponse.json({ shippingCents });
}
