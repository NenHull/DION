'use strict';

/**
 * DION — fast @Table materialization from typed columns.
 *
 * The Rust addon (`parseTableTypedNative`) delivers each column in bulk:
 *   number → Float64Array (+ optional validity)
 *   bool   → Uint8Array   (+ optional validity)
 *   dict   → dict: string[] + codes: Uint32Array (0xFFFFFFFF = null)
 *   text   → text: string + offsets: Uint32Array (UTF-16) (+ optional validity)
 *
 * Building the rows here, in a generated function with a fixed object shape, lets
 * V8 use a single hidden class and JIT code — measured at ~6% of the cost of
 * JSON.parse for the same objects. Creating each value through N-API cost ~6x.
 */

const NULL_CODE = 0xFFFFFFFF;

/** Cache of generated functions per shape (column names + types). */
const builders = new Map();
/** true when `new Function` is forbidden in this process. */
let codegenBlocked = false;

/** The same rows the generated function builds (see cellExpr), without generating code. */
function materializeRowsGeneric(table) {
  const n = table.rowCount;
  const names = table.columns;
  const cols = table.cols;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const row = {};
    for (let j = 0; j < cols.length; j++) {
      const c = cols[j];
      let v;
      if (c.kind === 'dict') {
        const k = c.codes[i];
        v = k === NULL_CODE ? null : c.dict[k];
      } else if (c.validity && c.validity[i] === 0) {
        v = null;
      } else if (c.kind === 'number') {
        v = c.values[i];
      } else if (c.kind === 'bool') {
        v = c.values[i] === 1;
      } else if (c.kind === 'text') {
        v = c.text.slice(c.offsets[i], c.offsets[i + 1]);
      } else {
        throw new Error(`Unknown typed column: ${c.kind}`);
      }
      row[names[j]] = v;
    }
    out[i] = row;
  }
  return out;
}

function cellExpr(col, j) {
  const valid = col.validity ? `v${j}[i] === 0 ? null : ` : '';
  switch (col.kind) {
    case 'number': return `${valid}a${j}[i]`;
    case 'bool': return `${valid}a${j}[i] === 1`;
    case 'dict': return `(k = a${j}[i]) === ${NULL_CODE} ? null : d${j}[k]`;
    case 'text': return `${valid}t${j}.slice(a${j}[i], a${j}[i + 1])`;
    default: throw new Error(`Unknown typed column: ${col.kind}`);
  }
}

function getBuilder(table) {
  const signature = table.columns.map((name, j) => {
    const c = table.cols[j];
    return `${name}\u0000${c.kind}\u0000${c.validity ? 1 : 0}`;
  }).join('\u0001');
  let build = builders.get(signature);
  if (build) return build;

  // Names go into the code only as JSON literals (escaped); values never do.
  const fields = table.columns
    .map((name, j) => `${JSON.stringify(name)}: ${cellExpr(table.cols[j], j)}`)
    .join(', ');
  const body = `
    let k;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = { ${fields} };
    }
    return out;`;
  const params = ['n'];
  table.cols.forEach((_, j) => params.push(`a${j}`, `v${j}`, `d${j}`, `t${j}`));
  try {
    build = new Function(...params, body); // eslint-disable-line no-new-func
  } catch (e) {
    // Code generation forbidden (CSP, --disallow-code-generation-from-strings):
    // parse used to throw EvalError. Now the rows are built without generated code.
    if (!(e instanceof EvalError)) throw e;
    codegenBlocked = true;
    return null;
  }
  if (builders.size > 256) builders.clear();
  builders.set(signature, build);
  return build;
}

/**
 * Converts the output of `parseTableTypedNative` into rows (objects), in the same
 * shape the generic parser produces for `data[tableName]`.
 * @param {object} table
 * @returns {object[]}
 */
function materializeRows(table) {
  const build = codegenBlocked ? null : getBuilder(table);
  if (build === null) return materializeRowsGeneric(table);
  const args = [table.rowCount];
  for (const c of table.cols) {
    const values = c.kind === 'dict' ? c.codes : c.kind === 'text' ? c.offsets : c.values;
    args.push(values, c.validity, c.dict, c.text);
  }
  return build(...args);
}

/** Values of a typed column as a plain Array (null for nulls), in row order. */
function columnValues(table, j) {
  const c = table.cols[j];
  const n = table.rowCount;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    if (c.kind === 'dict') {
      const k = c.codes[i];
      out[i] = k === NULL_CODE ? null : c.dict[k];
    } else if (c.validity && c.validity[i] === 0) {
      out[i] = null;
    } else if (c.kind === 'number') {
      out[i] = c.values[i];
    } else if (c.kind === 'bool') {
      out[i] = c.values[i] === 1;
    } else {
      out[i] = c.text.slice(c.offsets[i], c.offsets[i + 1]);
    }
  }
  return out;
}

module.exports = { materializeRows, columnValues, NULL_CODE };
