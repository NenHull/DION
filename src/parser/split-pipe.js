'use strict';

/**
 * Splits a table line on '|' and returns each cell with the surrounding spaces
 * trimmed. A '|' preceded by an odd number of '\' is an escape (`\|`) and stays
 * inside the cell; `castValue` turns it into '|' later. With an even number
 * (`\\|`), the backslash is escaped and the '|' separates cells.
 *
 * Avoids `.split('|').map(s => s.trim())`, which creates two temporary arrays.
 * @param {string} line
 * @returns {string[]}
 */
function splitPipe(line) {
  const result = [];
  let start = 0;
  let backslashes = 0;
  for (let i = 0; i <= line.length; i++) {
    const ch = line[i];
    if (i === line.length || (ch === '|' && (backslashes & 1) === 0)) {
      let s = start, e = i;
      while (s < e && line[s] === ' ') s++;
      while (e > s && line[e - 1] === ' ') e--;
      result.push(line.substring(s, e));
      start = i + 1;
      backslashes = 0;
    } else if (ch === '\\') {
      backslashes++;
    } else {
      backslashes = 0;
    }
  }
  return result;
}

module.exports = { splitPipe };
