// Functions shared by Node and the browser.
import type {
  DionInput, DionDocument, ParseOptions, StringifyOptions, ParseTableOptions, ColumnarTable,
  ValidationResult, DionModel, ModelValidationResult, GBNFOptions, DionNonce, ReplayGuard,
  ReplayGuardOptions, HmacAlgorithm, StreamOptions, StreamEvent,
} from './common';

/**
 * Reads a DION text: `{ metadata, data }`. Throws DionSyntaxError,
 * DionTypeError or DionLimitError, with `code`, `line` and `column`.
 *
 * The data type is not checked: `T` is only a declaration by the caller
 * (to check it, use a `@Model` and `validateModel`).
 */
export declare function parse<T = Record<string, unknown>>(text: DionInput, options?: ParseOptions): DionDocument<T>;
/** Same as `parse`. */
export declare function parseDocument<T = Record<string, unknown>>(text: DionInput, options?: ParseOptions): DionDocument<T>;
/** Only the data (`parse(text).data`). */
export declare function parseValue<T = Record<string, unknown>>(text: DionInput, options?: ParseOptions): T;
/** Each @Table of the document in columns, without one object per row. */
export declare function parseTable(text: DionInput, options?: ParseTableOptions): Record<string, ColumnarTable>;

/**
 * Writes DION. Accepts a document (`{ metadata, data }`) or an object with
 * the data: each key becomes a block (object → @Struct, array of objects →
 * @Table or `- ` items, text with line breaks → @Blob).
 */
export declare function stringify(value: DionDocument<unknown> | Record<string, unknown>, options?: StringifyOptions): string;
/** Rewrites a DION text in canonical form (or in the requested profile). */
export declare function format(text: DionInput, options?: ParseOptions & StringifyOptions): string;
/** Checks whether the text is valid DION, without throwing. */
export declare function validate(text: DionInput, options?: ParseOptions): ValidationResult;

/** Checks a value against a parsed `@Model` (`doc.data.__model__Name`). */
export declare function validateModel(value: unknown, model: DionModel, options?: { allowExtra?: boolean }): ModelValidationResult;
/** Fingerprint of a `@Model`: 64 hexadecimal digits. */
export declare function modelFingerprint(model: DionModel): string;
/**
 * Checks each `@Schema[Model] fingerprint` of the document against the models.
 * Throws DionSchemaError (SCHEMA_UNKNOWN_MODEL, SCHEMA_MISMATCH).
 */
export declare function checkSchema(doc: DionDocument<unknown>, models?: Record<string, DionModel> | DionDocument<unknown>): true;
/** GBNF grammar of a `@Model`, for constrained generation (llama.cpp, vLLM, SGLang). */
export declare function toGBNF(model: DionModel, options?: GBNFOptions): string;

/**
 * Short syntax guide for a model to read (or write) the given DION text:
 * it explains only what the text uses (table, struct, lists, types...). Send it
 * in the prompt along with the text. It does not check whether the text is valid. `lang`: 'en' (default) or 'pt'.
 */
export declare function llmGuide(text: string, options?: { lang?: 'en' | 'pt' }): string;

/** HMAC of the canonical payload, with Web Crypto: a hexadecimal hash. */
export declare function signHMAC(doc: DionDocument<unknown>, secretKey: string, algorithm?: HmacAlgorithm): Promise<string>;
export declare function verifyHMAC(doc: DionDocument<unknown>, secretKey: string, reportedHash: string, algorithm?: HmacAlgorithm): Promise<boolean>;
/** A new `@Nonce` (current instant and random id) for `metadata.nonce`. */
export declare function createNonce(nowMs?: number): DionNonce;
/** Receiver guard against replay of documents with `@Nonce`. */
export declare function createReplayGuard(options?: ReplayGuardOptions): ReplayGuard;

/** `@Stream` records with Web Streams: `response.body.pipeThrough(...)`. */
export declare function createWebStreamParser(options?: StreamOptions): TransformStream<string | Uint8Array | ArrayBuffer, StreamEvent>;

export declare const version: string;
