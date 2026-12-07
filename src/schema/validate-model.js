'use strict';

/**
 * DION — runtime validation by @Model
 *
 * Checks an object (for example, a parsed @Struct or a received JSON)
 * against the fields of a @Model. It does not throw: it returns the list of problems.
 *
 *   const doc = DION.parseDocument(text);
 *   const r = DION.validateModel(doc.data.user, doc.data.__model__User);
 *   if (!r.valid) console.log(r.errors);
 *
 * Rules (@Model v1 — spec/dion-text-format.md §@Model):
 *  - every declared field is required; `null` is accepted (DION uses `~`
 *    for a missing value of any type);
 *  - `$` text, `#` finite number, `?` boolean, `*` RFC 3339 DateTime with a
 *    timezone, `%` object of strings, `&` array of strings without duplicates;
 *  - `field[]` is an array whose items follow the field's type;
 *  - undeclared fields are an error, unless `{ allowExtra: true }`.
 */

const { isDateTime } = require('../stringify/type-inference');

const TYPE_NAMES = {
  '$': 'text',
  '#': 'number',
  '?': 'boolean',
  '*': 'DateTime',
  '%': 'map',
  '&': 'set',
};

function describe(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (value instanceof Set) return 'Set';
  return typeof value;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Set);
}

/** `true` if `value` (non-null) is of the symbol's type. */
function matchesSymbol(symbol, value) {
  switch (symbol) {
    case '$': return typeof value === 'string';
    case '#': return typeof value === 'number' && Number.isFinite(value);
    case '?': return typeof value === 'boolean';
    case '*': return typeof value === 'string' && isDateTime(value);
    case '%':
      return isPlainObject(value) && Object.values(value).every((v) => typeof v === 'string');
    case '&': {
      const items = value instanceof Set ? [...value] : value;
      return Array.isArray(items) && items.every((i) => typeof i === 'string')
        && new Set(items).size === items.length;
    }
    default: return false;
  }
}

/**
 * @param {unknown} value - object to validate
 * @param {{ name?: string, fields: Array<{ name: string, symbol: string, isArray?: boolean }> }} model
 *   - a `data["__model__Name"]` from `DION.parseDocument`
 * @param {{ allowExtra?: boolean }} [options]
 * @returns {{ valid: boolean, errors: Array<{ path: string, code: string, message: string }> }}
 */
function validateModel(value, model, options = {}) {
  if (!model || !Array.isArray(model.fields)) {
    throw new TypeError('DION.validateModel: model must be a parsed @Model ({ name, fields })');
  }
  const errors = [];
  const add = (path, code, message) => errors.push({ path, code, message });

  if (!isPlainObject(value)) {
    add('', 'MODEL_NOT_OBJECT', `Expected an object for @Model[${model.name ?? ''}], got ${describe(value)}`);
    return { valid: false, errors };
  }

  const declared = new Set();
  for (const field of model.fields) {
    declared.add(field.name);
    const typeName = TYPE_NAMES[field.symbol] ?? field.symbol;
    if (!Object.prototype.hasOwnProperty.call(value, field.name)) {
      add(field.name, 'MODEL_MISSING_FIELD', `Missing required field: ${field.name} (${typeName}${field.isArray ? '[]' : ''})`);
      continue;
    }
    const v = value[field.name];
    if (v === null) continue;

    if (field.isArray) {
      if (!Array.isArray(v)) {
        add(field.name, 'MODEL_TYPE_MISMATCH', `${field.name}: expected an array of ${typeName}, got ${describe(v)}`);
        continue;
      }
      v.forEach((item, i) => {
        if (item !== null && !matchesSymbol(field.symbol, item)) {
          add(`${field.name}[${i}]`, 'MODEL_TYPE_MISMATCH',
            `${field.name}[${i}]: expected ${typeName}, got ${describe(item)}`);
        }
      });
    } else if (!matchesSymbol(field.symbol, v)) {
      add(field.name, 'MODEL_TYPE_MISMATCH', `${field.name}: expected ${typeName}, got ${describe(v)}`);
    }
  }

  if (!options.allowExtra) {
    for (const key of Object.keys(value)) {
      if (!declared.has(key)) {
        add(key, 'MODEL_UNKNOWN_FIELD', `Field not declared in @Model[${model.name ?? ''}]: ${key}`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

module.exports = { validateModel };
