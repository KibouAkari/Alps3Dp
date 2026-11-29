import { NextResponse } from "next/server";
import { z } from "zod";

import { db, lockUserForUpdate } from "@/lib/db";
import { hashOpaqueToken } from "@/lib/security";

// Consumes a one-time email verification link. Tokens are single-use and
// time-limited, and only the hash is ever stored/looked up.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (!token) return NextResponse.redirect(new URL("/auth/login?verified=missing", url.origin));
  return NextResponse.redirect(new URL(`/auth/verify-email?token=${encodeURIComponent(token)}`, url.origin));
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = z.object({ token: z.string().min(20).max(256) }).safeParse(body);
  const token = parsed.success ? parsed.data.token : null;

  if (!token) {
    return NextResponse.json({ error: "Ungültiger Bestätigungslink." }, { status: 400 });
  }

  const tokenHash = hashOpaqueToken(token);
  const verified = await db.$transaction(async (tx) => {
    const record = await tx.emailVerificationToken.findFirst({
      where: {
        tokenHash,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (!record) return false;

    await lockUserForUpdate(tx, record.userId);
    const currentRecord = await tx.emailVerificationToken.findFirst({
      where: {
        tokenHash,
        userId: record.userId,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (!currentRecord) return false;

    const account = await tx.user.findUnique({ where: { id: currentRecord.userId }, select: { email: true, pendingEmail: true } });
    if (!account) return false;
    if (account.pendingEmail) {
      const conflict = await tx.user.findFirst({
        where: { id: { not: currentRecord.userId }, OR: [{ email: account.pendingEmail }, { pendingEmail: account.pendingEmail }] },
        select: { id: true },
      });
      if (conflict) return false;
    }

    await tx.user.update({
      where: { id: currentRecord.userId },
      data: account.pendingEmail
        ? { email: account.pendingEmail, pendingEmail: null, emailVerifiedAt: new Date() }
        : { emailVerifiedAt: new Date() },
    });
    await tx.emailVerificationToken.update({
      where: { id: currentRecord.id },
      data: { usedAt: new Date() },
    });
    if (account.pendingEmail) {
      await tx.passwordResetToken.deleteMany({
        where: { userId: currentRecord.userId, usedAt: null },
      });
    }
    return true;
  });
  if (!verified) return NextResponse.json({ error: "Der Link ist ungültig, abgelaufen oder bereits verwendet." }, { status: 400 });
  return NextResponse.json({ success: true });
}
