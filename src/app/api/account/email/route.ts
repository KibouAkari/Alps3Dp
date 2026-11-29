import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { getAppBaseUrl } from "@/lib/app-url";
import { db, lockEmailReservation, lockUserForUpdate } from "@/lib/db";
import { sendEmailChangeNotice, sendVerifyEmail } from "@/lib/mail";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { createOpaqueToken, hashOpaqueToken, verifyPassword } from "@/lib/security";
import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";

// Changing the email requires the current password and re-verification of
// the new address before it becomes the account's email of record.
const updateEmailSchema = z.object({
  newEmail: z.string().email(),
  currentPassword: z.string().min(1),
});


export async function PATCH(request: Request) {
  const sessionUser = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  if (!sessionUser) {
    return NextResponse.json({ error: "Nicht eingeloggt." }, { status: 401 });
  }

  const ip = getClientIp(request);
  const rateLimit = await checkRateLimit({
    namespace: "account-email",
    identifier: `${ip}:${sessionUser.id}`,
    limit: 5,
    windowMs: 15 * 60 * 1000,
  });
  if (rateLimit.limited) {
    return NextResponse.json(
      { error: "Zu viele Versuche. Bitte spaeter erneut versuchen." },
      { status: 429, headers: { "Retry-After": String(rateLimit.retryAfterSeconds) } },
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = updateEmailSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Ungueltige Eingaben." }, { status: 400 });
  }

  const user = await db.user.findUnique({ where: { id: sessionUser.id } });
  if (!user) {
    return NextResponse.json({ error: "Benutzer nicht gefunden." }, { status: 404 });
  }

  const passwordOk = await verifyPassword(parsed.data.currentPassword, user.passwordHash);
  if (!passwordOk) {
    return NextResponse.json({ error: "Aktuelles Passwort ist falsch." }, { status: 401 });
  }

  const newEmail = parsed.data.newEmail.trim().toLowerCase();
  if (newEmail === user.email) {
    return NextResponse.json({ error: "Neue E-Mail ist identisch zur aktuellen." }, { status: 400 });
  }

  const verifyToken = createOpaqueToken();

  let result: "missing" | "invalid" | "same" | "taken" | "updated";
  try {
    result = await db.$transaction(async (tx) => {
    await lockUserForUpdate(tx, user.id);
    await lockEmailReservation(tx, newEmail);
    const currentUser = await tx.user.findUnique({
      where: { id: user.id },
      select: { id: true, email: true, passwordHash: true },
    });
    if (!currentUser) return "missing" as const;
    if (currentUser.passwordHash !== user.passwordHash) return "invalid" as const;
    if (currentUser.email === newEmail) return "same" as const;

    const taken = await tx.user.findFirst({ where: { OR: [{ email: newEmail }, { pendingEmail: newEmail }] }, select: { id: true } });
    if (taken) return "taken" as const;

    await tx.emailVerificationToken.deleteMany({ where: { userId: currentUser.id } });
    await tx.user.update({
      where: { id: currentUser.id },
      data: {
        pendingEmail: newEmail,
      },
    });
    await tx.emailVerificationToken.create({
      data: {
        userId: currentUser.id,
        tokenHash: hashOpaqueToken(verifyToken),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });
    return "updated" as const;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "E-Mail-Adresse ist bereits vergeben." }, { status: 409 });
    }
    throw error;
  }
  if (result === "missing") {
    return NextResponse.json({ error: "Benutzer nicht gefunden." }, { status: 404 });
  }
  if (result === "invalid") {
    return NextResponse.json({ error: "Aktuelles Passwort ist falsch." }, { status: 401 });
  }
  if (result === "same") {
    return NextResponse.json({ error: "Neue E-Mail ist identisch zur aktuellen." }, { status: 400 });
  }
  if (result === "taken") {
    return NextResponse.json({ error: "E-Mail ist bereits vergeben." }, { status: 409 });
  }

  const appUrl = getAppBaseUrl();
  let verificationEmailAccepted = false;
  try {
    await sendVerifyEmail(newEmail, `${appUrl}/api/auth/verify-email?token=${verifyToken}`);
    verificationEmailAccepted = true;
  } catch {
    console.error("[account:email-change] Verification mail provider unavailable");
  }
  try {
    await sendEmailChangeNotice(user.email, newEmail);
  } catch {
    console.error("[account:email-change] Notice to existing address failed");
  }

  return NextResponse.json({
    success: true,
    verificationEmailAccepted,
    email: user.email,
    pendingEmail: newEmail,
    emailVerified: Boolean(user.emailVerifiedAt),
    message: verificationEmailAccepted
      ? "Bitte bestätige die neue Adresse. Bis dahin bleibt deine bisherige E-Mail aktiv."
      : "Der Versand ist fehlgeschlagen. Deine bisherige E-Mail bleibt aktiv.",
  });
}
