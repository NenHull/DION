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
function resolveLimits(userLimits) {
  const limits = Object.assign({}, DEFAULT_LIMITS);
  if (userLimits == null) return limits;
  // Every check is `actual > limit`, which is never true against undefined or
  // NaN: such a value used to turn the limit off without a word.
  for (const key of Object.keys(userLimits)) {
    const value = userLimits[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !(value >= 0)) {
      throw new TypeError(`DION: limits.${key} must be a number >= 0 (got ${String(value)})`);
    }
    limits[key] = value;
  }
  return limits;
}

module.exports = { DEFAULT_LIMITS, resolveLimits };
