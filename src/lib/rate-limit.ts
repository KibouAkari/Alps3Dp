import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { Prisma } from "@prisma/client";

import { db } from "@/lib/db";

type RateLimitResult = {
  limited: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

const fallbackBuckets = new Map<string, { count: number; resetAt: number }>();
let warnedMissingRateLimitTable = false;

function isMissingRateLimitTable(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2010") return false;
  const message = String(error.meta?.message || "");
  return String(error.meta?.code || "") === "42P01" && message.includes("RateLimitBucket");
}

function checkInMemoryRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  const current = fallbackBuckets.get(key);
  const bucket = !current || current.resetAt <= now
    ? { count: 1, resetAt: now + windowMs }
    : { count: current.count + 1, resetAt: current.resetAt };
  fallbackBuckets.set(key, bucket);

  if (Math.random() < 0.01) {
    for (const [storedKey, stored] of fallbackBuckets) {
      if (stored.resetAt <= now) fallbackBuckets.delete(storedKey);
    }
  }

  return {
    limited: bucket.count > limit,
    remaining: Math.max(0, limit - bucket.count),
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

export function getClientIp(request: Request) {
  // Only trust proxy headers when the hosting platform guarantees they are
  // overwritten by the trusted edge.
  if (process.env.VERCEL === "1" || process.env.TRUSTED_PROXY === "1") {
    const candidates = [
      request.headers.get("x-real-ip"),
      ...(process.env.VERCEL === "1" ? [] : (request.headers.get("x-forwarded-for") || "").split(",")),
    ];
    for (const candidate of candidates) {
      const ip = candidate?.trim();
      if (ip && isIP(ip)) return ip;
    }
  }
  return "unknown";
}

export async function checkRateLimit(options: {
  namespace: string;
  identifier: string;
  limit: number;
  windowMs: number;
}): Promise<RateLimitResult> {
  const key = createHash("sha256").update(`${options.namespace}:${options.identifier}`).digest("hex");
  let rows: Array<{ count: number; resetAt: Date }>;
  try {
    rows = await db.$queryRaw<Array<{ count: number; resetAt: Date }>>`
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
  } catch (error) {
    // Keep existing accounts able to authenticate during a staged rollout where
    // the application is deployed before the RateLimitBucket migration. This
    // fallback is process-local; normal operation still uses shared Postgres.
    if (!isMissingRateLimitTable(error)) throw error;
    if (!warnedMissingRateLimitTable) {
      console.error("[rate-limit] RateLimitBucket is missing; using temporary process-local limits until migrations are applied");
      warnedMissingRateLimitTable = true;
    }
    return checkInMemoryRateLimit(key, options.limit, options.windowMs);
  }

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
