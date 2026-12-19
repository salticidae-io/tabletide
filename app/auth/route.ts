import { NextResponse } from "next/server";
import { authenticateTokenWithHints } from "@/lib/auth";
import { assertConfiguredHostAllowed } from "@/lib/allowlist";
import { getConfig } from "@/lib/config";
import { getStoredCredential } from "@/lib/credentialStore";
import { toErrorResponse } from "@/lib/errors";
import { SESSION_COOKIE_NAME } from "@/lib/http";
import { encodeSession } from "@/lib/session";
import { getTokenStore } from "@/lib/tokenStore";
import { LOCALE_COOKIE, localeFromHint } from "@/lib/i18n/config";

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const tokens = url.searchParams.getAll("token");
    if (tokens.length !== 1 || tokens[0] === undefined || tokens[0].length > 8_192) {
      return Response.json(
        { error: { code: "INVALID_TOKEN", message: "Invalid or expired authentication token." } },
        { status: 401, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } },
      );
    }

    const config = getConfig();
    const { session, localeHint } = await authenticateTokenWithHints(tokens[0], {
      tokenSecret: config.tokenSecret,
      tokenStore: getTokenStore(),
      credentialStore: { get: getStoredCredential },
      assertHostAllowed: assertConfiguredHostAllowed,
      now: () => Math.floor(Date.now() / 1_000),
      sessionTtlSeconds: config.sessionTtlSeconds,
      maxTokenLifetimeSeconds: config.tokenMaxLifetimeSeconds,
    });
    const response = NextResponse.redirect(new URL("/", request.url), { status: 303 });
    response.cookies.set(SESSION_COOKIE_NAME, encodeSession(session, config.tokenSecret), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/",
      maxAge: config.sessionTtlSeconds,
      expires: new Date(session.expiresAt * 1_000),
    });
    const locale = localeHint === undefined ? undefined : localeFromHint(localeHint);
    if (locale !== undefined) {
      response.cookies.set(LOCALE_COOKIE, locale, {
        maxAge: 31_536_000,
        path: "/",
        sameSite: "lax",
      });
    }
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  } catch (error) {
    const response = toErrorResponse(error);
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }
}