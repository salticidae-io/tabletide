import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/errors";
import { assertJsonSameOrigin, SESSION_COOKIE_NAME } from "@/lib/http";

export async function POST(request: Request): Promise<Response> {
  try {
    assertJsonSameOrigin(request);
    const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    response.cookies.set(SESSION_COOKIE_NAME, "", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/",
      maxAge: 0,
    });
    return response;
  } catch (error) {
    return toErrorResponse(error);
  }
}