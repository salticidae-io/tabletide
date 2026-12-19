import { AppError } from "./errors";

export type CsvLimits = {
  readonly maxBytes?: number;
  readonly maxRows?: number;
  readonly maxColumns?: number;
};

const DEFAULT_LIMITS = { maxBytes: 5_000_000, maxRows: 50_000, maxColumns: 256 } as const;

function invalidCsv(message: string): never {
  throw new AppError(400, "INVALID_CSV", message);
}

export function parseCsv(input: string, limits: CsvLimits = {}): readonly (readonly string[])[] {
  const maxBytes = limits.maxBytes ?? DEFAULT_LIMITS.maxBytes;
  const maxRows = limits.maxRows ?? DEFAULT_LIMITS.maxRows;
  const maxColumns = limits.maxColumns ?? DEFAULT_LIMITS.maxColumns;
  if (Buffer.byteLength(input, "utf8") > maxBytes) {
    throw new AppError(413, "IMPORT_TOO_LARGE", "The CSV file exceeds the 5 MB import limit.");
  }

  const source = input.startsWith("\uFEFF") ? input.slice(1) : input;
  if (source.length === 0) return invalidCsv("The CSV file is empty.");

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let quoteClosed = false;
  let endedWithRecordSeparator = false;

  const addField = (): void => {
    row.push(field);
    field = "";
    quoteClosed = false;
    if (row.length > maxColumns) invalidCsv("The CSV file has too many columns.");
  };

  const addRow = (): void => {
    addField();
    rows.push(row);
    row = [];
    if (rows.length > maxRows) throw new AppError(413, "IMPORT_TOO_LARGE", "The CSV file exceeds the 50,000 row import limit.");
  };

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === undefined) continue;

    if (inQuotes) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
          quoteClosed = true;
        }
      } else {
        field += character;
      }
      endedWithRecordSeparator = false;
      continue;
    }

    if (quoteClosed && character !== "," && character !== "\r" && character !== "\n") {
      return invalidCsv("Unexpected text follows a quoted CSV field.");
    }
    if (character === '"') {
      if (field !== "") return invalidCsv("A quoted CSV field must begin at the start of the field.");
      inQuotes = true;
      endedWithRecordSeparator = false;
    } else if (character === ",") {
      addField();
      endedWithRecordSeparator = false;
    } else if (character === "\r" || character === "\n") {
      if (character === "\r" && source[index + 1] !== "\n") return invalidCsv("CSV record separators must be CRLF or LF.");
      if (character === "\r") index += 1;
      addRow();
      endedWithRecordSeparator = true;
    } else {
      field += character;
      endedWithRecordSeparator = false;
    }
  }

  if (inQuotes) return invalidCsv("The CSV file contains an unterminated quoted field.");
  if (!endedWithRecordSeparator || row.length > 0 || field !== "" || quoteClosed) addRow();
  if (rows.length === 0 || rows[0]?.length === 0) return invalidCsv("The CSV file must contain a header row.");

  const width = rows[0]?.length ?? 0;
  if (rows.some((record) => record.length !== width)) {
    return invalidCsv("Every CSV row must contain the same number of columns as the header.");
  }
  return rows;
}