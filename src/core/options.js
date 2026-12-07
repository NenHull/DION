'use strict';

const { DEFAULT_LIMITS, resolveLimits } = require('./limits');

/**
 * DION — parse and stringify options
 */

// Only 'strict' exists. 'compatible' and 'lossless' were listed but did nothing,
// and asking for them turned off every fast path: they are now an error.
const MODES = Object.freeze(['strict']);
const PROP_ORDERS = Object.freeze(['preserve', 'sorted']);

/**
 * Resolves and validates parse options.
 * @param {object} [opts]
 * @returns {object}
 */
function resolveParseOptions(opts = {}) {
  const mode = opts.mode || 'strict';
  if (!MODES.includes(mode)) {
    throw new TypeError(`DION: invalid mode "${mode}". Use: ${MODES.join(', ')}`);
  }

  return {
    mode,
    limits: resolveLimits(opts.limits),
  };
}

/**
 * Resolves and validates stringify options.
 * @param {object} [opts]
 * @returns {object}
 */
function resolveStringifyOptions(opts = {}) {
  const propertyOrder = opts.propertyOrder || 'preserve';
  if (!PROP_ORDERS.includes(propertyOrder)) {
    throw new TypeError(`DION: invalid propertyOrder "${propertyOrder}". Use: ${PROP_ORDERS.join(', ')}`);
  }

  return {
    indentWidth: opts.indentWidth || 2,
    propertyOrder,
    finalNewline: opts.finalNewline !== false,    // default: true
  };
}

module.exports = { resolveParseOptions, resolveStringifyOptions, MODES, PROP_ORDERS };
