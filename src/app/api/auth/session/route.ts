import { NextResponse } from "next/server";

import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";

// Lets client components ask "who am I?" without exposing the session token
// itself; the cookie stays httpOnly and is only read server-side here.

export async function GET(request: Request) {
  const user = await getSessionUserFromToken(getSessionTokenFromRequest(request));

  if (!user) {
    return NextResponse.json({ user: null });
  }

  return NextResponse.json({ user });
}
