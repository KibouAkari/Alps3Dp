import { createHash } from "node:crypto";

import { db } from "@/lib/db";

type RateLimitResult = {
  limited: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

export function getClientIp(request: Request) {
  // Vercel overwrites this header at its trusted edge. On other hosts, proxy
  // headers are client-controlled unless the deployment adds a trusted proxy.
  if (process.env.VERCEL === "1") return request.headers.get("x-real-ip")?.trim() || "unknown";
  return "unknown";
}

export async function checkRateLimit(options: {
  namespace: string;
  identifier: string;
  limit: number;
  windowMs: number;
}): Promise<RateLimitResult> {
  const key = createHash("sha256").update(`${options.namespace}:${options.identifier}`).digest("hex");
  const rows = await db.$queryRaw<Array<{ count: number; resetAt: Date }>>`
    INSERT INTO "RateLimitBucket" ("key", "count", "resetAt")
    VALUES (${key}, 1, NOW() + (${options.windowMs} * INTERVAL '1 millisecond'))
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE
        WHEN "RateLimitBucket"."resetAt" <= NOW() THEN 1
        ELSE "RateLimitBucket"."count" + 1
      END,
      "resetAt" = CASE
        WHEN "RateLimitBucket"."resetAt" <= NOW() THEN EXCLUDED."resetAt"
        ELSE "RateLimitBucket"."resetAt"
      END
    RETURNING "count", "resetAt"
  `;

  if (Math.random() < 0.005) {
    void db.$executeRaw`DELETE FROM "RateLimitBucket" WHERE "resetAt" < NOW() - INTERVAL '1 day'`.catch(() => undefined);
  }

  const bucket = rows[0];
  const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt.getTime() - Date.now()) / 1000));
  return {
    limited: bucket.count > options.limit,
    remaining: Math.max(0, options.limit - bucket.count),
    retryAfterSeconds,
  };
}
