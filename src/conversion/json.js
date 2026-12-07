'use strict';

/**
 * DION ↔ JSON — two-way converter
 *
 * Profile A (JSON-compatible):
 *   null, boolean, number, string, array, object
 *
 * Declared LOSSES (DION → JSON):
 *   - DateTime: converted to an ISO string (loses the DION type)
 *   - Map: converted to a plain JSON object (loses the % annotation)
 *   - Set: converted to a JSON array (loses semantic deduplication)
 *   - Table: converted to an array of objects (loses the schema declaration)
 *   - Blob: converted to a string with \n (loses the > annotation)
 *   - Transport metadata (route, sign, encrypt): dropped by default
 *
 * Declared LOSSES (JSON → DION):
 *   - Extra types (undefined) mapped to null
 *   - Arrays of homogeneous objects are promoted to @Table automatically
 */

const { parse } = require('../parser/parser');
const { stringify } = require('../stringify/canonical-stringifier');

/**
 * Converts a JSON string to DION.
 * @param {string} jsonText
 * @param {object} [opts]
 * @param {string} [opts.rootName='data'] - Name of the root block
 * @returns {string}
 */
function fromJSON(jsonText, opts = {}) {
  const value = JSON.parse(jsonText);
  const rootName = opts.rootName || 'data';

  const doc = {
    metadata: {},
    data: { [rootName]: value },
  };

  return stringify(doc);
}

/**
 * Converts a DionDocument to JSON.
 * @param {object} doc - DionDocument { metadata, data }
 * @param {object} [opts]
 * @param {boolean} [opts.pretty=false]
 * @param {boolean} [opts.includeMetadata=false]
 * @returns {string}
 */
function toJSON(doc, opts = {}) {
  const pretty = opts.pretty === true;
  const includeMetadata = opts.includeMetadata === true;

  const output = includeMetadata
    ? { metadata: doc.metadata, data: doc.data }
    : doc.data;

  return JSON.stringify(output, null, pretty ? 2 : 0);
}

/**
 * Parses DION text and converts it to a JSON string.
 * @param {string} dionText
 * @param {object} [opts]
 * @returns {string}
 */
function dionToJSON(dionText, opts = {}) {
  const doc = parse(dionText);
  return toJSON(doc, opts);
}

/**
 * Parses JSON and converts it to DION text.
 * @param {string} jsonText
 * @param {object} [opts]
 * @returns {string}
 */
function jsonToDION(jsonText, opts = {}) {
  return fromJSON(jsonText, opts);
}

module.exports = { fromJSON, toJSON, dionToJSON, jsonToDION };
