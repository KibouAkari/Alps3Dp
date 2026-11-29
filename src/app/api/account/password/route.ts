import { NextResponse } from "next/server";
import { z } from "zod";

import { db, lockUserForUpdate } from "@/lib/db";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { hashPassword, hashOpaqueToken, verifyPassword } from "@/lib/security";
import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";

// Self-service password change while already signed in; requires re-entering
// the current password even though a valid session cookie is present.
const updatePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128),
});


export async function PATCH(request: Request) {
  const sessionUser = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  if (!sessionUser) {
    return NextResponse.json({ error: "Nicht eingeloggt." }, { status: 401 });
  }

  // A stolen session cookie shouldn't be enough to brute-force the current
  // password, so this is rate-limited per account in addition to per IP.
  const ip = getClientIp(request);
  const rateLimit = await checkRateLimit({
    namespace: "account-password",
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
  const parsed = updatePasswordSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Ungueltige Eingaben." }, { status: 400 });
  }

  if (parsed.data.currentPassword === parsed.data.newPassword) {
    return NextResponse.json({ error: "Neues Passwort muss sich unterscheiden." }, { status: 400 });
  }

  const currentToken = getSessionTokenFromRequest(request);
  const passwordHash = await hashPassword(parsed.data.newPassword);
  const result = await db.$transaction(async (tx) => {
    await lockUserForUpdate(tx, sessionUser.id);
    const user = await tx.user.findUnique({
      where: { id: sessionUser.id },
      select: { passwordHash: true },
    });
    if (!user) return "missing" as const;
    if (!(await verifyPassword(parsed.data.currentPassword, user.passwordHash))) {
      return "invalid" as const;
    }

    await tx.user.update({
      where: { id: sessionUser.id },
      data: { passwordHash, pendingEmail: null },
    });
    await tx.emailVerificationToken.deleteMany({ where: { userId: sessionUser.id } });
    // Keep the current session alive but sign the account out everywhere else.
    await tx.userSession.deleteMany({
      where: {
        userId: sessionUser.id,
        ...(currentToken ? { tokenHash: { not: hashOpaqueToken(currentToken) } } : {}),
      },
    });
    return "updated" as const;
  });

  if (result === "missing") return NextResponse.json({ error: "Benutzer nicht gefunden." }, { status: 404 });
  if (result === "invalid") return NextResponse.json({ error: "Aktuelles Passwort ist falsch." }, { status: 401 });

  return NextResponse.json({ success: true, message: "Passwort wurde aktualisiert." });
}
