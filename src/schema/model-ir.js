'use strict';

/**
 * DION — Schema IR (Intermediate Representation)
 *
 * Intermediate representation independent of TypeScript.
 * Used by the code generators.
 *
 * @see spec/dion-data-model.md §@Model
 */

const DION_TYPES = Object.freeze([
  'string', 'number', 'boolean', 'datetime', 'map', 'set', 'array', 'object', 'null',
]);

const SYMBOL_TO_TYPE = Object.freeze({
  '$': 'string',
  '#': 'number',
  '?': 'boolean',
  '*': 'datetime',
  '%': 'map',
  '&': 'set',
});

/**
 * @typedef {Object} DionSchemaField
 * @property {string} name
 * @property {string} type - One of DION_TYPES
 * @property {boolean} required
 * @property {boolean} nullable
 * @property {boolean} isArray
 * @property {unknown} [default]
 * @property {string} [description]
 */

/**
 * @typedef {Object} DionSchema
 * @property {string} name
 * @property {string} [version]
 * @property {DionSchemaField[]} fields
 */

/**
 * Creates a schema IR from a parsed @Model.
 * @param {object} modelData - { name: string, fields: Array }
 * @returns {DionSchema}
 */
function modelToSchema(modelData) {
  if (!modelData || !modelData.fields) {
    throw new TypeError('modelToSchema: invalid modelData');
  }

  const fields = modelData.fields.map(f => ({
    name: f.name,
    type: SYMBOL_TO_TYPE[f.symbol] || 'string',
    required: true,      // v1: every field is required by default
    nullable: false,     // v1: not nullable by default
    isArray: f.isArray || false,
    default: undefined,
    description: undefined,
  }));

  return {
    name: modelData.name,
    version: undefined,
    fields,
  };
}

module.exports = { DionSchema: null, DION_TYPES, SYMBOL_TO_TYPE, modelToSchema };
