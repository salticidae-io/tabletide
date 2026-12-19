import { cookies } from "next/headers";
import { io } from "next/cache";
import { getConfig } from "./config";
import { AppError } from "./errors";
import { decodeSession, type SessionData } from "./session";

export const SESSION_COOKIE_NAME = "tabletide_session";

export async function getCurrentSession(): Promise<SessionData | null> {
  const cookieStore = await cookies();
  await io();
  const value = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!value) return null;
  return decodeSession(value, getConfig().tokenSecret);
}

export async function requireCurrentSession(): Promise<SessionData> {
  const session = await getCurrentSession();
  if (!session) throw new AppError(401, "UNAUTHENTICATED", "A valid session is required.");
  return session;
}

export function assertJsonSameOrigin(request: Request): void {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new AppError(415, "UNSUPPORTED_MEDIA_TYPE", "Send this request as application/json.");
  }

  const origin = request.headers.get("origin");
  if (!origin) throw new AppError(403, "INVALID_ORIGIN", "This request origin is not allowed.");

  try {
    const requestUrl = new URL(request.url);
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",", 1)[0]?.trim();
    const host = forwardedHost || request.headers.get("host") || requestUrl.host;
    const forwardedProtocol = request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim().toLowerCase();
    const protocol = forwardedProtocol || requestUrl.protocol.slice(0, -1);
    if (protocol !== "http" && protocol !== "https") {
      throw new AppError(403, "INVALID_ORIGIN", "This request origin is not allowed.");
    }

    const expectedOrigin = new URL(`${protocol}://${host}`).origin;
    const providedOrigin = new URL(origin);
    if (
      providedOrigin.origin !== expectedOrigin
      || providedOrigin.username !== ""
      || providedOrigin.password !== ""
      || providedOrigin.pathname !== "/"
      || providedOrigin.search !== ""
      || providedOrigin.hash !== ""
    ) {
      throw new AppError(403, "INVALID_ORIGIN", "This request origin is not allowed.");
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(403, "INVALID_ORIGIN", "This request origin is not allowed.", { cause: error });
  }
}

export async function readJsonBody(request: Request, maxBytes: number, description: string): Promise<unknown> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new AppError(413, "REQUEST_TOO_LARGE", `The ${description} request exceeds the allowed size.`);
  }

  let text = "";
  let totalBytes = 0;
  const reader = request.body?.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    if (reader !== undefined) {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        totalBytes += chunk.value.byteLength;
        if (totalBytes > maxBytes) {
          throw new AppError(413, "REQUEST_TOO_LARGE", `The ${description} request exceeds the allowed size.`);
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    }
  } catch (cause) {
    if (cause instanceof AppError) {
      if (reader !== undefined) await reader.cancel(cause);
      throw cause;
    }
    if (reader !== undefined) await reader.cancel(cause);
    throw new AppError(400, "INVALID_REQUEST", `The ${description} request could not be read.`, { cause });
  } finally {
    reader?.releaseLock();
  }

  try {
    return JSON.parse(text) as unknown;
  } catch (cause) {
    throw new AppError(400, "INVALID_REQUEST", `The ${description} request must contain valid JSON.`, { cause });
  }
}