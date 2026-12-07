'use strict';

/**
 * Rules for @Nonce[instant] id and @Schema[Model] fingerprint, used
 * by the lexer (reading) and by the stringifier (writing). The same rules live
 * in the Rust parser (native/crates/dion-core/src/parser.rs: nonce_directive,
 * schema_directive).
 */

const NONCE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const NONCE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SCHEMA_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const SCHEMA_FINGERPRINT = /^[0-9a-f]{64}$/;
const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

const isSchemaName = (name) => SCHEMA_NAME.test(name) && !FORBIDDEN_NAMES.has(name);

module.exports = { NONCE_TIME, NONCE_ID, SCHEMA_FINGERPRINT, FORBIDDEN_NAMES, isSchemaName };
