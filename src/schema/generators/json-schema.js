'use strict';

/**
 * DION — JSON Schema generator (Draft 7)
 * Generates JSON Schema from the Schema IR.
 */

const { modelToSchema } = require('../model-ir');

const TYPE_MAP = {
  'string':   { type: 'string' },
  'number':   { type: 'number' },
  'boolean':  { type: 'boolean' },
  'datetime': { type: 'string', format: 'date-time' },
  'map':      { type: 'object', additionalProperties: { type: 'string' } },
  'set':      { type: 'array', uniqueItems: true, items: { type: 'string' } },
  'array':    { type: 'array' },
  'object':   { type: 'object' },
  'null':     { type: 'null' },
};

/**
 * Generates JSON Schema Draft 7 from an array of schemas.
 * @param {import('../model-ir').DionSchema[]} schemas
 * @returns {object} - JSON Schema object
 */
function generateJSONSchema(schemas) {
  const definitions = {};

  for (const schema of schemas) {
    const properties = {};
    const required = [];

    for (const field of schema.fields) {
      let typeDef = TYPE_MAP[field.type] || { type: 'string' };

      if (field.isArray) {
        typeDef = { type: 'array', items: typeDef };
      }

      if (field.nullable) {
        typeDef = { oneOf: [typeDef, { type: 'null' }] };
      }

      if (field.description) {
        typeDef = { ...typeDef, description: field.description };
      }

      if (field.default !== undefined) {
        typeDef = { ...typeDef, default: field.default };
      }

      properties[field.name] = typeDef;

      if (field.required) {
        required.push(field.name);
      }
    }

    definitions[schema.name] = {
      type: 'object',
      title: schema.name,
      properties,
      required: required.length > 0 ? required : undefined,
      additionalProperties: false,
    };
  }

  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    definitions,
  };
}

/**
 * Generates JSON Schema from parsed @Model data.
 * @param {object} parsedData
 * @returns {object}
 */
function generateFromParsed(parsedData) {
  const schemas = [];
  for (const [key, value] of Object.entries(parsedData)) {
    if (key.startsWith('__model__') && value && value.fields) {
      schemas.push(modelToSchema(value));
    }
  }
  if (schemas.length === 0) throw new Error('No @Model found');
  return generateJSONSchema(schemas);
}

module.exports = { generateJSONSchema, generateFromParsed };
