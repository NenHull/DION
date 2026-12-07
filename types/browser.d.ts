// DION types for the browser, Deno, Bun and edge: no DXB, no accelerator and
// no Node streaming (use createWebStreamParser).
export * from './common';
export * from './api';

/** Always false in the browser. */
export declare function isNativeAvailable(): false;

declare const DION: typeof import('./browser');
export default DION;
