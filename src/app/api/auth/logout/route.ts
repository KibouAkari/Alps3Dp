import { NextResponse } from "next/server";

import { destroySession, AUTH_COOKIE_NAME } from "@/lib/session";

// Revokes the session server-side (not just client-side cookie removal), so a
// stolen cookie can't keep working after the user logs out.
export async function POST(request: Request) {
  const token = request.headers
    .get("cookie")
    ?.split(";")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${AUTH_COOKIE_NAME}=`))
    ?.split("=")[1];

  await destroySession(token);

  const response = NextResponse.json({ success: true });
  response.cookies.set(AUTH_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(0),
  });

  return response;
}
