import { AppError } from "./errors";
import { connectionDetailsSchema, type ConnectionDetails } from "./db/types";
import type { StoredCredential } from "./credentialStore";
import type { TokenStore } from "./tokenStore";
import { verifyToken } from "./token";
import type { TokenPayload } from "./token";
import type { SessionData } from "./session";

export type AuthDependencies = {
  readonly tokenSecret: string;
  readonly tokenStore: TokenStore;
  readonly credentialStore: { get(id: string): Promise<StoredCredential | null> };
  readonly assertHostAllowed: (host: string) => Promise<unknown>;
  readonly now: () => number;
  readonly sessionTtlSeconds: number;
  readonly maxTokenLifetimeSeconds: number;
};

function resolveConnection(payload: TokenPayload, credential: StoredCredential | null): ConnectionDetails {
  if (payload.target.kind === "inline") {
    return connectionDetailsSchema.parse({
      engine: payload.target.engine,
      host: payload.target.host,
      port: payload.target.port,
      user: payload.target.user,
      password: payload.target.password,
      ...(payload.target.database === undefined ? {} : { database: payload.target.database }),
      tls: payload.target.tls ?? false,
      readOnly: payload.readOnly ?? true,
    });
  }

  if (!credential) {
    throw new AppError(401, "INVALID_TOKEN", "Invalid or expired authentication token.");
  }

  return connectionDetailsSchema.parse({
    ...credential,
    readOnly: payload.readOnly ?? true,
  });
}

export async function authenticateTokenWithHints(
  token: string,
  dependencies: AuthDependencies,
): Promise<{ readonly session: SessionData; readonly localeHint?: string }> {
  const now = dependencies.now();
  const payload = verifyToken(token, dependencies.tokenSecret, {
    now,
    maxLifetimeSeconds: dependencies.maxTokenLifetimeSeconds,
  });

  if (!(await dependencies.tokenStore.consume(payload.jti, payload.exp))) {
    throw new AppError(401, "INVALID_TOKEN", "Invalid or expired authentication token.");
  }

  const credential = payload.target.kind === "ref"
    ? await dependencies.credentialStore.get(payload.target.ref)
    : null;
  const connection = resolveConnection(payload, credential);
  await dependencies.assertHostAllowed(connection.host);

  return {
    session: {
      expiresAt: now + dependencies.sessionTtlSeconds,
      tokenId: payload.jti,
      connection,
    },
    ...(payload.locale === undefined ? {} : { localeHint: payload.locale }),
  };
}

export async function authenticateToken(token: string, dependencies: AuthDependencies): Promise<SessionData> {
  const { session } = await authenticateTokenWithHints(token, dependencies);
  return session;
}