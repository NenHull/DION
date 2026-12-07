#!/usr/bin/env node
'use strict';

/**
 * DION CLI — command-line tool
 *
 * Commands:
 *   dion parse <file.dion>            - Parses and prints as JSON
 *   dion format <file.dion>           - Formats canonically
 *   dion validate <file.dion>         - Validates the syntax (returns 0 = ok, 1 = error)
 *   dion convert <input> --to <fmt>   - Converts between formats (json, dion, ts, json-schema)
 *   dion inspect <file.dion>          - Inspects the document structure
 *
 * Exit codes:
 *   0 = success
 *   1 = user error (invalid file, wrong argument)
 *   2 = internal error
 */

const fs = require('fs');
const path = require('path');
const { parse, parseDocument, stringify, format, DionSyntaxError, DionTypeError, DionLimitError } = require('../index');
const { dionToJSON, jsonToDION } = require('../conversion/json');

const args = process.argv.slice(2);
const command = args[0];

const isQuiet = args.includes('--quiet');
const isJSON = args.includes('--output') && args[args.indexOf('--output') + 1] === 'json';
const isSorted = args.includes('--sorted');

function log(...msgs) {
  if (!isQuiet) console.log(...msgs);
}

function err(msg, code = 1) {
  if (isJSON) {
    console.error(JSON.stringify({ error: msg }));
  } else {
    console.error('Error:', msg);
  }
  process.exit(code);
}

function readFile(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    err(`File not found: ${resolved}`);
  }
  return fs.readFileSync(resolved, 'utf8');
}

// ── Commands ────────────────────────────────────────────────

switch (command) {

  case 'parse': {
    const file = args[1];
    if (!file) err('Usage: dion parse <file.dion>');

    try {
      const text = readFile(file);
      const doc = parseDocument(text);
      console.log(JSON.stringify(doc, null, 2));
    } catch (e) {
      if (e instanceof DionSyntaxError || e instanceof DionTypeError || e instanceof DionLimitError) {
        if (isJSON) {
          console.error(JSON.stringify(e.toJSON()));
        } else {
          console.error(e.format ? e.format() : e.message);
        }
        process.exit(1);
      }
      err(e.message, 2);
    }
    break;
  }

  case 'format': {
    const file = args[1];
    if (!file) err('Usage: dion format <file.dion>');

    try {
      const text = readFile(file);
      const formatted = format(text, { propertyOrder: isSorted ? 'sorted' : 'preserve' });

      const forceFlag = args.includes('--force');
      if (args.includes('--write')) {
        if (!forceFlag && formatted === text) {
          log('File is already in canonical form.');
        } else {
          fs.writeFileSync(path.resolve(file), formatted, 'utf8');
          log(`Formatted: ${file}`);
        }
      } else {
        process.stdout.write(formatted);
      }
    } catch (e) {
      if (e instanceof DionSyntaxError || e instanceof DionTypeError) {
        console.error(e.format ? e.format() : e.message);
        process.exit(1);
      }
      err(e.message, 2);
    }
    break;
  }

  case 'validate': {
    const file = args[1];
    if (!file) err('Usage: dion validate <file.dion>');

    try {
      const text = readFile(file);
      parseDocument(text);
      log(`✓ ${file} is valid`);
      process.exit(0);
    } catch (e) {
      if (e instanceof DionSyntaxError || e instanceof DionTypeError || e instanceof DionLimitError) {
        if (isJSON) {
          console.error(JSON.stringify(e.toJSON()));
        } else {
          console.error(`✗ ${file}:`);
          console.error(e.format ? e.format() : e.message);
        }
        process.exit(1);
      }
      err(e.message, 2);
    }
    break;
  }

  case 'convert': {
    const file = args[1];
    const toIdx = args.indexOf('--to');
    const toFmt = toIdx !== -1 ? args[toIdx + 1] : null;

    if (!file || !toFmt) err('Usage: dion convert <file> --to <json|dion|ts|json-schema|gbnf>');

    try {
      const text = readFile(file);
      const ext = path.extname(file).toLowerCase();

      let result;
      if (toFmt === 'gbnf') {
        // Grammar for constrained generation (llama.cpp --grammar-file).
        if (ext !== '.dion') err('Generating gbnf requires a .dion file with a @Model');
        const { data } = parseDocument(text);
        const names = Object.keys(data).filter((k) => k.startsWith('__model__')).map((k) => k.slice(9));
        if (names.length === 0) err(`No @Model found in ${file}`);
        const opt = (flag) => { const i = args.indexOf(flag); return i === -1 ? undefined : args[i + 1]; };
        const model = opt('--model') || (names.length === 1 ? names[0] : null);
        if (!model) err(`The file has several @Models (${names.join(', ')}): pick one with --model <Name>`);
        if (!names.includes(model)) err(`@Model[${model}] not found in ${file} (available: ${names.join(', ')})`);
        result = require('../grammar/gbnf').toGBNF(data[`__model__${model}`], {
          as: opt('--as') || 'table',
          name: opt('--name'),
          nulls: !args.includes('--no-nulls'),
          maxRows: opt('--max-rows') === undefined ? undefined : Number(opt('--max-rows')),
        }).trimEnd();
      } else if (toFmt === 'ts' || toFmt === 'json-schema') {
        // Generates types from the document's @Models (formerly `dionc`).
        if (ext !== '.dion') err(`Generating ${toFmt} requires a .dion file with a @Model`);
        const { data } = parseDocument(text);
        if (!Object.keys(data).some((k) => k.startsWith('__model__'))) {
          err(`No @Model found in ${file}`);
        }
        if (toFmt === 'ts') {
          result = require('../schema/generators/typescript').generateFromParsed(data);
        } else {
          const schema = require('../schema/generators/json-schema').generateFromParsed(data);
          result = JSON.stringify(schema, null, 2);
        }
      } else if (toFmt === 'json') {
        if (ext === '.dion') {
          result = dionToJSON(text, { pretty: true });
        } else {
          err(`Converting ${ext} to JSON is not supported in this version`);
        }
      } else if (toFmt === 'dion') {
        if (ext === '.json') {
          result = jsonToDION(text);
        } else {
          err(`Converting ${ext} to DION is not supported in this version`);
        }
      } else {
        err(`Unknown format: ${toFmt}. Use: json, dion, ts, json-schema, gbnf`);
      }

      console.log(result);
    } catch (e) {
      err(e.message, e instanceof DionSyntaxError ? 1 : 2);
    }
    break;
  }

  case 'inspect': {
    const file = args[1];
    if (!file) err('Usage: dion inspect <file.dion>');

    try {
      const text = readFile(file);
      const doc = parseDocument(text);
      const info = {
        file: path.resolve(file),
        bytes: Buffer.byteLength(text, 'utf8'),
        blocks: Object.keys(doc.data).length,
        hasRoute: !!doc.metadata.route,
        hasSign: !!doc.metadata.sign,
        hasEncrypt: !!doc.metadata.encrypt,
        hasNonce: !!doc.metadata.nonce,
        hasSchema: !!doc.metadata.schema,
        blockNames: Object.keys(doc.data),
      };
      console.log(JSON.stringify(info, null, 2));
    } catch (e) {
      if (e instanceof DionSyntaxError || e instanceof DionTypeError) {
        console.error(e.format ? e.format() : e.message);
        process.exit(1);
      }
      err(e.message, 2);
    }
    break;
  }

  default: {
    console.log(`
DION CLI v2.0

Available commands:
  dion parse   <file.dion>                  Parses and prints as JSON
  dion format  <file.dion>                  Formats canonically (--write to save)
  dion validate <file.dion>                 Validates the syntax
  dion convert <file> --to <fmt>            Converts: json, dion; ts and json-schema generate types from the @Models
  dion convert <schema.dion> --to gbnf      GBNF grammar of a @Model for constrained generation
      [--model Name] [--as table|struct] [--name block] [--max-rows N] [--no-nulls]
  dion inspect <file.dion>                  Inspects the structure

Global options:
  --quiet              Silences informational output
  --output json        Errors in structured JSON format
  --sorted             Sorts properties alphabetically

Exit codes: 0=success  1=user error  2=internal error
`);
    process.exit(0);
  }
}
