import { NextResponse } from "next/server";
import { z } from "zod";

import { getAppBaseUrl } from "@/lib/app-url";
import { db, lockUserForUpdate } from "@/lib/db";
import { sendPasswordResetEmail } from "@/lib/mail";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { createOpaqueToken, hashOpaqueToken } from "@/lib/security";

// Always responds with success regardless of whether the email exists, so
// this endpoint can't be used to enumerate registered accounts.
const forgotSchema = z.object({
  email: z.string().email(),
});

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const ipRateLimit = await checkRateLimit({
    namespace: "auth-forgot-ip",
    identifier: ip,
    limit: 8,
    windowMs: 30 * 60 * 1000,
  });
  if (ipRateLimit.limited) {
    return NextResponse.json(
      { error: "Zu viele Anfragen. Bitte spaeter erneut versuchen." },
      {
        status: 429,
        headers: { "Retry-After": String(ipRateLimit.retryAfterSeconds) },
      },
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = forgotSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: "Ungültige E-Mail." }, { status: 400 });
  }

  const email = parsed.data.email.trim().toLowerCase();
  const emailRateLimit = await checkRateLimit({
    namespace: "auth-forgot-email",
    identifier: `${ip}:${email}`,
    limit: 3,
    windowMs: 30 * 60 * 1000,
  });
  if (emailRateLimit.limited) {
    return NextResponse.json(
      { success: true },
      {
        headers: { "Retry-After": String(emailRateLimit.retryAfterSeconds) },
      },
    );
  }

  const user = await db.user.findUnique({ where: { email } });

  if (user) {
    const token = createOpaqueToken();

    // Invalidate previous pending reset links. Only the latest link can
    // reset the account, reducing risk from delayed or forwarded emails.
    const issued = await db.$transaction(async (tx) => {
      await lockUserForUpdate(tx, user.id);
      const currentUser = await tx.user.findUnique({
        where: { id: user.id },
        select: { id: true, email: true },
      });
      if (!currentUser || currentUser.email !== email) return false;

      await tx.passwordResetToken.deleteMany({
        where: { userId: user.id, usedAt: null },
      });
      await tx.passwordResetToken.create({
        data: {
          userId: currentUser.id,
          tokenHash: hashOpaqueToken(token),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      return true;
    });

    if (issued) {
      const appUrl = getAppBaseUrl();
      try {
        await sendPasswordResetEmail(email, `${appUrl}/auth/reset-password?token=${token}`);
      } catch (error) {
        // Never let a mail-provider failure leak whether the account exists.
        console.error("[auth:forgot-password:mail]", error);
      }
    }
  }

  return NextResponse.json({ success: true });
}
