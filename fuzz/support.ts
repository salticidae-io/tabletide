import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { AppError } from "../lib/errors";

const numRuns = Number(process.env.FUZZ_RUNS ?? 100);
const configuredSeed = process.env.FUZZ_SEED === undefined ? undefined : Number(process.env.FUZZ_SEED);
const configuredPath = process.env.FUZZ_PATH;
const timeLimit = process.env.FUZZ_TIME_LIMIT_MS === undefined ? undefined : Number(process.env.FUZZ_TIME_LIMIT_MS);

fc.configureGlobal({
  numRuns: Number.isInteger(numRuns) && numRuns > 0 ? numRuns : 100,
  ...(configuredSeed !== undefined && Number.isInteger(configuredSeed) ? { seed: configuredSeed } : {}),
  ...(configuredPath === undefined ? {} : { path: configuredPath }),
  ...(timeLimit !== undefined && Number.isInteger(timeLimit) && timeLimit > 0
    ? { interruptAfterTimeLimit: timeLimit }
    : {}),
});

export function expectOnly<T>(action: () => T, codes: readonly string[]): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AppError } {
  try {
    return { ok: true, value: action() };
  } catch (error) {
    if (error instanceof AppError && codes.includes(error.code)) return { ok: false, error };
    throw error;
  }
}

export function loadCorpus(target: string): readonly string[] {
  const directory = join(fileURLToPath(new URL(".", import.meta.url)), "corpus", target);
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((entry) => readFileSync(join(directory, entry.name), "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

const sqlCharacters = [
  "SELECT", "INSERT", "UPDATE", "DELETE", "EXPLAIN", "`", "'", '"', ";", "--", "#", "/*", "*/", "\\", " ", "\n", "\t", "é", "💾",
];
const csvCharacters = [",", '"', "\r", "\n", "a", "0", " ", "é", "💾", "\uFEFF"];

export const sqlTextArbitrary = fc.array(fc.constantFrom(...sqlCharacters), { maxLength: 256 }).map((parts) => parts.join(""));
export const csvTextArbitrary = fc.array(fc.constantFrom(...csvCharacters), { maxLength: 512 }).map((parts) => parts.join(""));

export function decodeSqlStringLiteral(literal: string): string {
  if (!literal.startsWith("'") || !literal.endsWith("'")) throw new TypeError("Expected a quoted SQL string literal.");
  let decoded = "";
  for (let index = 1; index < literal.length - 1; index += 1) {
    const character = literal[index];
    if (character === "\\") {
      index += 1;
      const escaped = literal[index];
      const escapes: Readonly<Record<string, string>> = {
        "0": "\0", b: "\b", t: "\t", n: "\n", r: "\r", Z: "\u001a", "'": "'", "\\": "\\",
      };
      decoded += escaped === undefined ? "" : (escapes[escaped] ?? escaped);
    } else if (character === "'" && literal[index + 1] === "'") {
      decoded += "'";
      index += 1;
    } else {
      decoded += character ?? "";
    }
  }
  return decoded;
}

export function decodeQuotedIdentifier(identifier: string, dialect: "mysql" | "clickhouse" = "mysql"): string {
  if (!identifier.startsWith("`") || !identifier.endsWith("`")) throw new TypeError("Expected a quoted SQL identifier.");
  let decoded = "";
  for (let index = 1; index < identifier.length - 1; index += 1) {
    const character = identifier[index];
    if (character === "\\" && dialect === "clickhouse") {
      index += 1;
      decoded += identifier[index] ?? "";
    } else if (character === "`" && identifier[index + 1] === "`") {
      decoded += "`";
      index += 1;
    } else {
      decoded += character ?? "";
    }
  }
  return decoded;
}