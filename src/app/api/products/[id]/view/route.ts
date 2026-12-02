import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const requestOrigin = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();

  if (
    origin !== requestOrigin ||
    (fetchSite !== null && fetchSite !== "same-origin") ||
    contentType !== "application/json"
  ) {
    return NextResponse.json({ recorded: false }, { status: 415, headers: { "Cache-Control": "no-store" } });
  }

  const { id } = await context.params;
  const limit = await checkRateLimit({
    namespace: "product-view",
    identifier: getClientIp(request),
    limit: 120,
    windowMs: 60 * 60 * 1000,
  });
  if (limit.limited) {
    return NextResponse.json({ recorded: false }, { status: 429, headers: { "Cache-Control": "no-store" } });
  }

  // Use raw SQL so Prisma's @updatedAt hook does not treat a page view as a
  // content edit and change sitemap metadata/order.
  const updated = await db.$executeRaw`
    UPDATE "Product"
    SET "clicks" = "clicks" + 1
    WHERE "id" = ${id}
      AND "isHidden" = false
      AND "deletedAt" IS NULL
  `;
  if (updated !== 1) {
    return NextResponse.json({ recorded: false }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  return NextResponse.json({ recorded: true }, { headers: { "Cache-Control": "no-store" } });
}
