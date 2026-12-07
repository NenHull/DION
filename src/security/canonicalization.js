'use strict';

/**
 * DION — canonicalization for HMAC signing
 *
 * Canonicalization comes before signing so that any formatting
 * variation produces the same hash.
 *
 * Flow:
 *   parse → extract the signature → canonicalize the signable content → verify the HMAC
 */

const { stringify } = require('../stringify/canonical-stringifier');

/**
 * Produces the canonical signable payload of a DionDocument.
 * Removes the @Sign directive from the output (it cannot be part of the hash).
 *
 * @param {import('../parser/parser').DionDocument} doc
 * @returns {string}
 */
function canonicalizeForSigning(doc) {
  // Clones the document without the signature
  const docWithoutSign = {
    metadata: { ...doc.metadata, sign: undefined },
    data: doc.data,
  };
  // Removes undefined
  if (!docWithoutSign.metadata.sign) delete docWithoutSign.metadata.sign;

  // Serializes with propertyOrder=sorted for maximum stability
  return stringify(docWithoutSign, { propertyOrder: 'sorted' });
}

module.exports = { canonicalizeForSigning };
