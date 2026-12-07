'use strict';

/**
 * DION — @Model fingerprint and @Schema check.
 *
 * Problem: the sender and the receiver may have different versions of a
 * @Model and nobody notices. The idea comes from Kafka's Schema Registry (each message
 * carries the schema id): the document declares
 *
 *   @Schema[User] 3f2a…(64 hex)
 *
 * and the receiver compares it with the fingerprint of the @Model it has.
 *
 * The fingerprint is the SHA-256 of the canonical form of the fields, IN THE DECLARED
 * ORDER (order matters: it is the column order in DXB and in tables):
 *
 *   "DION-MODEL-1\n" + one line per field: symbol + name + "[]" if a list
 *
 * The model name is not included (renaming does not change the structure); it is already in
 * the @Schema brackets. Changing a symbol, a name, the order, `[]` or adding and
 * removing fields changes the fingerprint.
 */

const { sha256Hex } = require('../core/sha256');
const { DionSchemaError, ERROR_CODES } = require('../core/errors');

const PREFIX = 'DION-MODEL-1\n';
const SYMBOLS = new Set(['$', '#', '?', '*', '%', '&']);

/**
 * @param {{ fields: Array<{ name: string, symbol: string, isArray?: boolean }> }} model
 *   The object from `doc.data.__model__<Name>`.
 * @returns {string} 64 hexadecimal digits
 */
function modelFingerprint(model) {
  if (!model || !Array.isArray(model.fields)) {
    throw new TypeError('DION.modelFingerprint: expected a parsed @Model ({ fields: [...] }), '
      + 'for example DION.parseDocument(text).data.__model__User');
  }
  let text = PREFIX;
  for (const f of model.fields) {
    if (!f || typeof f.name !== 'string' || f.name === '' || /[\r\n]/.test(f.name) || !SYMBOLS.has(f.symbol)) {
      throw new TypeError(`DION.modelFingerprint: invalid field in the @Model: ${JSON.stringify(f)}`);
    }
    text += `${f.symbol}${f.name}${f.isArray ? '[]' : ''}\n`;
  }
  return sha256Hex(text);
}

/** `models` can be { Name: model } or a parsed document with @Model. */
function lookupModel(models, name) {
  if (!models) return undefined;
  const source = models.data && typeof models.data === 'object' ? models.data : null;
  if (source) return Object.prototype.hasOwnProperty.call(source, `__model__${name}`) ? source[`__model__${name}`] : undefined;
  return Object.prototype.hasOwnProperty.call(models, name) ? models[name] : undefined;
}

/**
 * Checks each `@Schema[Name] fingerprint` of the document against the @Model the
 * receiver has. Without `models`, it uses the document's own @Models (useful to
 * catch a @Model edited without updating the @Schema).
 *
 * @param {{ metadata?: object, data?: object }} doc - result of DION.parseDocument
 * @param {object} [models] - { Name: model } or a parsed document with the @Models
 * @returns {true} throws DionSchemaError (SCHEMA_UNKNOWN_MODEL / SCHEMA_MISMATCH)
 */
function checkSchema(doc, models) {
  const refs = (doc && doc.metadata && doc.metadata.schema) || {};
  const own = doc && doc.data ? doc : null;
  for (const name of Object.keys(refs)) {
    const model = models ? lookupModel(models, name) : lookupModel(own, name);
    if (!model) {
      throw new DionSchemaError({
        code: ERROR_CODES.SCHEMA_UNKNOWN_MODEL,
        message: `@Schema[${name}]: no @Model "${name}" to check against`,
        modelName: name,
      });
    }
    const expected = modelFingerprint(model);
    if (expected !== refs[name]) {
      throw new DionSchemaError({
        code: ERROR_CODES.SCHEMA_MISMATCH,
        message: `@Schema[${name}]: the document was made with another version of the @Model `
          + `(received ${refs[name].slice(0, 12)}…, expected ${expected.slice(0, 12)}…)`,
        modelName: name,
      });
    }
  }
  return true;
}

module.exports = { modelFingerprint, checkSchema };
