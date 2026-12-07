// DION types for Node (require and import). In the browser: browser.d.ts.
import type { Transform } from 'node:stream';
import type { DionDocument, StreamOptions } from './common';

export * from './common';
export * from './api';

/** `@Stream` records as a Node stream (Transform in objectMode, StreamEvent events). */
export declare function createStreamParser(options?: StreamOptions): Transform;

/** DXB binary format (Node only): tables of objects with the same keys. */
export declare const dxb: {
  /** DXB v2 (row-based). */
  encode(rows: Array<Record<string, unknown>>, options?: { checksum?: boolean; includeSchemaId?: boolean }): Uint8Array;
  /** DXB v3 (column-based): more compact and faster. */
  encodeV3(rows: Array<Record<string, unknown>>, options?: { checksum?: boolean; includeSchemaId?: boolean }): Uint8Array;
  /** Reads v2 and v3. Throws DxbDecodeError. */
  decode(buffer: Uint8Array, options?: { maxTableRows?: number; maxStringBytes?: number; verifyChecksum?: boolean }): {
    columns: string[];
    rows: Array<Record<string, unknown>>;
    meta?: Record<string, unknown>;
  };
};

/** true when the Rust accelerator (`dion-notation-native`) is installed. */
export declare function isNativeAvailable(): boolean;
/** Reads a @Table through the accelerator. Without it, throws. */
export declare function parseTableNative(text: string | Uint8Array): Record<string, unknown>;
/** Read through the accelerator; in the cases it does not cover, the result comes from the JavaScript parser. */
export declare function parseDocumentNative<T = Record<string, unknown>>(text: string | Uint8Array): DionDocument<T>;
export declare function validateNative(text: string | Uint8Array): { valid: boolean; error: string | null; line?: number; column?: number; offset?: number };
/** Fast header of a DXB buffer. */
export declare function parseFastHeaderNative(buffer: Uint8Array): Record<string, unknown>;
/** Same as `parseFastHeaderNative`. */
export declare function inspectHeader(buffer: Uint8Array): Record<string, unknown>;

declare const DION: typeof import('./index');
export default DION;
