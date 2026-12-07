// Types of the core (`dion-notation/core`): only reading and writing DION text.
export * from './common';
export { parse, parseDocument, parseValue, parseTable, stringify, format, validate, version } from './api';

declare const DION: typeof import('./core');
export default DION;
