'use strict';

const { DEFAULT_LIMITS, resolveLimits } = require('./limits');

/**
 * DION — parse and stringify options
 */

const MODES = Object.freeze(['strict', 'compatible', 'lossless']);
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
    allowLegacyAxon: opts.allowLegacyAxon === true,
    // When true, the AST with comments and metadata is returned
    lossless: mode === 'lossless',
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
    canonical: opts.canonical !== false,         // default: canonical
    indentWidth: opts.indentWidth || 2,
    propertyOrder,
    emitCloseMarker: opts.emitCloseMarker === true, // default: false
    finalNewline: opts.finalNewline !== false,    // default: true
  };
}

module.exports = { resolveParseOptions, resolveStringifyOptions, MODES, PROP_ORDERS };
