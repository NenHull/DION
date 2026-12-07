'use strict';

/**
 * DION — resource limits (DoS protection)
 * Configurable through options. Conservative, safe defaults.
 */
const DEFAULT_LIMITS = Object.freeze({
  maxDocumentBytes:  10 * 1024 * 1024,   // 10 MB
  maxLineLength:     65_536,              // 64 KB per line
  maxDepth:          64,                  // maximum object depth
  maxFields:         10_000,             // total fields per document
  maxArrayItems:     100_000,            // items in an inline array
  maxTableRows:      100_000,            // table rows
  maxBlobBytes:      50 * 1024 * 1024,   // 50 MB per blob
  maxStringBytes:    1 * 1024 * 1024,    // 1 MB per string
  maxDirectiveCount: 100,                // directives per document
});

/**
 * Merges the user's limits with the defaults.
 * @param {Partial<typeof DEFAULT_LIMITS>} userLimits
 * @returns {typeof DEFAULT_LIMITS}
 */
function resolveLimits(userLimits = {}) {
  return Object.assign({}, DEFAULT_LIMITS, userLimits);
}

module.exports = { DEFAULT_LIMITS, resolveLimits };
