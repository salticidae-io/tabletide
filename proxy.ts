import { NextResponse, type NextRequest } from "next/server";
import { LOCALE_COOKIE, negotiateLocale } from "@/lib/i18n/config";

export function proxy(request: NextRequest) {
  const locale = negotiateLocale(
    request.cookies.get(LOCALE_COOKIE)?.value,
    request.headers.get("accept-language"),
  );
  const response = NextResponse.rewrite(new URL(`/${locale}`, request.url));
  response.headers.set("Vary", "Cookie, Accept-Language");
  return response;
}

export const config = { matcher: "/" };