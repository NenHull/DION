// Node ESM entry: `import DION, { parseDocument } from 'dion-notation'`.
// Re-exports the CommonJS API (src/index.js) — same object, same addon.
import DION from './index.js';

export default DION;
export const {
  parse,
  parseDocument,
  parseValue,
  parseTable,
  stringify,
  format,
  validate,
  validateModel,
  modelFingerprint,
  checkSchema,
  toGBNF,
  createStreamParser,
  createWebStreamParser,
  signHMAC,
  verifyHMAC,
  createNonce,
  createReplayGuard,
  dxb,
  isNativeAvailable,
  parseTableNative,
  parseDocumentNative,
  validateNative,
  parseFastHeaderNative,
  inspectHeader,
  DionSyntaxError,
  DionTypeError,
  DionSchemaError,
  DionLimitError,
  DionSignatureError,
  DxbDecodeError,
  ERROR_CODES,
  version,
} = DION;
