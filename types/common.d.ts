// Common DION types (Node and browser). The API is in index.d.ts and browser.d.ts.

/** DION text: a string, or UTF-8 bytes (Buffer, Uint8Array, ArrayBuffer). */
export type DionInput = string | Uint8Array | ArrayBuffer;

/** Type symbol of a field: text, number, boolean, date, map, set. */
export type DionSymbol = '$' | '#' | '?' | '*' | '%' | '&';

/** A value read from a DION document. Dates (`*`) arrive as RFC 3339 text. */
export type DionValue =
  | string
  | number
  | boolean
  | null
  | DionValue[]
  | { [key: string]: DionValue };

/** Transport metadata (not part of the data). */
export interface DionMetadata {
  /** `@Route[api]` and the `@POST /path` shortcut. */
  route?: { method?: string; endpoint?: string; [key: string]: DionValue | undefined };
  /** `@Sign[algo] hash` */
  sign?: { algo: string; hash: string };
  /** `@Encrypt[algo]` */
  encrypt?: { algo: string };
  /** `@Nonce[instant] id` (against replay; see createNonce/createReplayGuard). */
  nonce?: DionNonce;
  /** `@Schema[Model] fingerprint`, per model. */
  schema?: Record<string, string>;
}

/**
 * DION document: transport metadata and data. Each block becomes a key
 * of `data` (`@Struct[cfg]` → `data.cfg`, `@Table[t]` → `data.t`, an array of
 * objects). A `@Model[Name]` becomes `data.__model__Name` (see DionModel).
 */
export interface DionDocument<T = Record<string, unknown>> {
  metadata: DionMetadata;
  data: T;
}

/** Resource limits (protection against DoS). All optional in the options. */
export interface DionLimits {
  /** Default 10 MB. */
  maxDocumentBytes: number;
  /** Default 65,536 characters. */
  maxLineLength: number;
  /** Default 64. */
  maxDepth: number;
  /** Default 10,000. */
  maxFields: number;
  /** Default 100,000. */
  maxArrayItems: number;
  /** Default 100,000. */
  maxTableRows: number;
  /** Default 50 MB. */
  maxBlobBytes: number;
  /** Default 1 MB. */
  maxStringBytes: number;
  /** Default 100. */
  maxDirectiveCount: number;
}

export interface ParseOptions {
  /** Default 'strict'. */
  mode?: 'strict' | 'compatible' | 'lossless';
  limits?: Partial<DionLimits>;
}

export interface StringifyOptions {
  /**
   * 'canonical' (default): stable form, the basis of HMAC and `format`.
   * 'llm': shorter, for prompts (fields without symbols, `|` without spaces).
   */
  profile?: 'canonical' | 'llm';
  /** Default 'preserve'. */
  propertyOrder?: 'preserve' | 'sorted';
}

export interface ParseTableOptions extends ParseOptions {
  /** 'typed': numbers in a Float64Array and booleans in a Uint8Array, with `validity`. */
  columnar?: 'typed';
}

/** A @Table in columns (`parseTable`). */
export interface ColumnarTable {
  columns: string[];
  /** Symbol of each column, in the order of `columns`. */
  types: string[];
  length: number;
  data: Record<string, unknown[] | Float64Array | Uint8Array>;
  /** With `columnar: 'typed'`: 1 where there is a value, 0 where it is null (`#` and `?` columns). */
  validity?: Record<string, Uint8Array>;
}

export interface ValidationResult {
  valid: boolean;
  errors: Error[];
}

/** A field of a `@Model`. */
export interface DionModelField {
  name: string;
  symbol: DionSymbol;
  isArray: boolean;
}

/** A parsed `@Model[Name]`: it is at `doc.data.__model__Name`. */
export interface DionModel {
  name?: string;
  fields: DionModelField[];
}

export interface ModelValidationResult {
  valid: boolean;
  errors: Array<{ path: string; code: string; message: string }>;
}

export interface GBNFOptions {
  /** 'table' (default): one line per record; 'struct': `$field=value`. */
  as?: 'table' | 'struct';
  /** Block name (default: the model name). */
  name?: string;
  /** Accept `~` (null). Default true. */
  nulls?: boolean;
  /** Table: at most N rows. */
  maxRows?: number;
}

export interface DionNonce {
  /** RFC 3339 instant with a timezone. */
  time: string;
  /** 1 to 128 characters [A-Za-z0-9._:-]. */
  id: string;
}

export interface ReplayGuardOptions {
  /** Maximum age of the instant. Default 300,000 (5 min). */
  maxAgeMs?: number;
  /** Tolerance for a clock running ahead. Default 30,000. */
  clockSkewMs?: number;
  /** Ids kept. Default 100,000. */
  maxEntries?: number;
  now?: () => number;
}

export interface ReplayGuard {
  /** Throws DionSignatureError (NONCE_MISSING, NONCE_EXPIRED, NONCE_FUTURE, NONCE_REPLAYED). */
  check(doc: DionDocument<unknown>): true;
  readonly size: number;
}

export type HmacAlgorithm = 'sha256' | 'sha384' | 'sha512';

export interface StreamOptions {
  maxBufferBytes?: number;
  maxLineLength?: number;
  limits?: Partial<DionLimits>;
}

/** A `@Stream` record. */
export interface StreamEvent {
  stream: string | null;
  data: Record<string, unknown>;
}

export type DionErrorCode =
  | 'UNKNOWN_SYMBOL' | 'MISSING_EQUALS' | 'INVALID_IDENTIFIER' | 'IMPOSSIBLE_INDENT' | 'AMBIGUOUS_INDENT'
  | 'INVALID_LIST_HEADER' | 'INVALID_LIST_ROW' | 'INVALID_LIST_ITEM' | 'INVALID_TABLE_HEADER'
  | 'CLOSE_WITHOUT_BLOCK' | 'CONTENT_OUTSIDE_BLOCK' | 'UNEXPECTED_DIRECTIVE' | 'MODEL_FIELD_VALUE'
  | 'INVALID_NONCE' | 'INVALID_SCHEMA_REF' | 'INVALID_UTF8' | 'TAB_IN_INDENT'
  | 'INVALID_NUMBER' | 'NUMBER_NAN' | 'NUMBER_INFINITY' | 'INVALID_BOOLEAN' | 'INVALID_DATETIME'
  | 'DATETIME_NO_TIMEZONE' | 'INVALID_ESCAPE'
  | 'TABLE_MISSING_COLUMN' | 'TABLE_EXTRA_COLUMN' | 'TABLE_WRONG_TYPE'
  | 'LIMIT_DOCUMENT_SIZE' | 'LIMIT_DEPTH' | 'LIMIT_FIELDS' | 'LIMIT_ARRAY_ITEMS' | 'LIMIT_TABLE_ROWS'
  | 'LIMIT_BLOB_BYTES' | 'LIMIT_STRING_BYTES' | 'LIMIT_LINE_LENGTH' | 'LIMIT_DIRECTIVES' | 'PROTOTYPE_POLLUTION'
  | 'SIGNATURE_MISMATCH' | 'SIGNATURE_NOT_CONFIGURED'
  | 'NONCE_MISSING' | 'NONCE_EXPIRED' | 'NONCE_FUTURE' | 'NONCE_REPLAYED'
  | 'SCHEMA_MISMATCH' | 'SCHEMA_UNKNOWN_MODEL'
  | 'DXB_INVALID_MAGIC' | 'DXB_INVALID_OPCODE' | 'DXB_TRUNCATED' | 'DXB_OVERFLOW';

/** Syntax error, with position and hint. */
export declare class DionSyntaxError extends Error {
  constructor(options?: {
    code?: string; message?: string; line?: number; column?: number; offset?: number;
    length?: number; sourceLine?: string; hint?: string;
  });
  code: DionErrorCode;
  /** 1 = first line. */
  line: number;
  /** 1 = first column. */
  column: number;
  offset: number;
  length: number;
  sourceLine: string;
  hint: string;
  /** Text with the line and a `^` marker under the column. */
  format(): string;
  toJSON(): {
    name: string; code: DionErrorCode; message: string; line: number; column: number;
    offset: number; length: number; sourceLine: string; hint: string;
  };
}

/** Invalid value for the type (number, boolean, date, escape...). */
export declare class DionTypeError extends DionSyntaxError {}

/** Document or object that does not follow a `@Model`. */
export declare class DionSchemaError extends Error {
  constructor(options?: { code?: string; message?: string; field?: string; modelName?: string });
  code: DionErrorCode;
  field: string;
  modelName: string;
  toJSON(): { name: string; code: DionErrorCode; message: string; field: string; modelName: string };
}

/** Resource limit exceeded, or forbidden key (PROTOTYPE_POLLUTION). */
export declare class DionLimitError extends Error {
  constructor(options?: {
    code?: string; message?: string; limit?: number; actual?: number; line?: number; column?: number; offset?: number;
  });
  code: DionErrorCode;
  limit: number;
  actual: number;
  /** Present when the limit concerns one point in the text. */
  line?: number;
  column?: number;
  offset?: number;
  toJSON(): Record<string, unknown>;
}

/** HMAC that does not match, or a failure of the replay protection. */
export declare class DionSignatureError extends Error {
  constructor(options?: { code?: string; message?: string });
  code: DionErrorCode;
  toJSON(): { name: string; code: DionErrorCode; message: string };
}

/** Failure decoding the DXB binary format. */
export declare class DxbDecodeError extends Error {
  constructor(options?: { code?: string; message?: string; offset?: number });
  code: DionErrorCode;
  offset: number;
  toJSON(): Record<string, unknown>;
}

/** All error codes, by name. */
export declare const ERROR_CODES: { readonly [K in DionErrorCode]: K };
