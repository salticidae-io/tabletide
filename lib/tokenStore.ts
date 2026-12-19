import type { Pool } from "mysql2/promise";
import { getConfig } from "./config";
import { getCredentialPool } from "./credentialStore";

export interface TokenStore {
  consume(jti: string, expiresAt: number): Promise<boolean>;
}

export class MemoryTokenStore implements TokenStore {
  private readonly consumed = new Map<string, number>();

  constructor(private readonly nowSeconds: () => number = () => Math.floor(Date.now() / 1_000)) {}

  async consume(jti: string, expiresAt: number): Promise<boolean> {
    const now = this.nowSeconds();
    for (const [id, expiry] of this.consumed) {
      if (expiry <= now) this.consumed.delete(id);
    }

    if (expiresAt <= now || this.consumed.has(jti)) return false;
    this.consumed.set(jti, expiresAt);
    return true;
  }
}

export class MySqlTokenStore implements TokenStore {
  constructor(private readonly poolProvider: () => Pool = getCredentialPool) {}

  async consume(jti: string, expiresAt: number): Promise<boolean> {
    try {
      await this.poolProvider().execute(
        "INSERT INTO tabletide_used_tokens (jti, expires_at) VALUES (?, ?)",
        [jti, new Date(expiresAt * 1_000)],
      );
      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) return false;
      throw new Error("Unable to record token use", { cause: error });
    }
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ER_DUP_ENTRY";
}

let processLocalTokenStore: MemoryTokenStore | undefined;

export function getTokenStore(): TokenStore {
  if (getConfig().credentialDbUrl) return new MySqlTokenStore();
  processLocalTokenStore ??= new MemoryTokenStore();
  return processLocalTokenStore;
}