import { AppError } from "./errors";

export type SqlDialect = "mysql" | "clickhouse";

function isLineCommentStart(sql: string, index: number): boolean {
  return sql[index] === "#" || (
    sql[index] === "-" &&
    sql[index + 1] === "-" &&
    sql[index + 2] !== undefined &&
    sql[index + 2].charCodeAt(0) <= 0x20
  );
}

export function splitSqlStatements(sql: string, dialect: SqlDialect = "mysql"): readonly string[] {
  const statements: string[] = [];
  let start = 0;
  let hasCode = false;
  let quote: "'" | '"' | "`" | undefined;

  for (let index = 0; index < sql.length;) {
    const character = sql[index];

    if (quote !== undefined) {
      if (character === "\\") {
        index += quote === "`" && dialect === "mysql" ? 1 : 2;
      } else if (character === quote && sql[index + 1] === quote) {
        index += 2;
      } else if (character === quote) {
        quote = undefined;
        index += 1;
      } else {
        index += 1;
      }
      continue;
    }

    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      hasCode = true;
      index += 1;
      continue;
    }

    if (character === ";") {
      const statement = sql.slice(start, index).trim();
      if (hasCode && statement !== "") statements.push(statement);
      start = index + 1;
      hasCode = false;
      index += 1;
      continue;
    }

    if (character === "/" && sql[index + 1] === "*") {
      const commentEnd = sql.indexOf("*/", index + 2);
      if (commentEnd === -1) {
        throw new AppError(400, "INVALID_SQL", "The SQL contains an unterminated block comment.");
      }
      index = commentEnd + 2;
      continue;
    }

    if (isLineCommentStart(sql, index)) {
      const lineEnd = sql.indexOf("\n", index + 1);
      index = lineEnd === -1 ? sql.length : lineEnd;
      continue;
    }

    if (character !== undefined && !/\s/.test(character)) hasCode = true;
    index += 1;
  }

  if (quote !== undefined) {
    throw new AppError(400, "INVALID_SQL", "The SQL contains an unterminated quoted value or identifier.");
  }

  const statement = sql.slice(start).trim();
  if (hasCode && statement !== "") statements.push(statement);
  return statements;
}

export function leadingKeyword(sql: string): string | undefined {
  let index = 0;
  while (index < sql.length) {
    while (index < sql.length && /\s/.test(sql[index] ?? "")) index += 1;

    if (sql[index] === "/" && sql[index + 1] === "*") {
      const commentEnd = sql.indexOf("*/", index + 2);
      if (commentEnd === -1) return undefined;
      index = commentEnd + 2;
      continue;
    }

    if (isLineCommentStart(sql, index)) {
      const lineEnd = sql.indexOf("\n", index + 1);
      if (lineEnd === -1) return undefined;
      index = lineEnd + 1;
      continue;
    }

    break;
  }

  return /[A-Za-z]+/.exec(sql.slice(index))?.[0]?.toUpperCase();
}