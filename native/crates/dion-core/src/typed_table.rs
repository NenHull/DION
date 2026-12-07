//! Typed `@Table` parse: output designed to cross the boundary into JS
//! with the FEWEST possible individual values.
//!
//! Why (measured on 2026-11-19): creating one JS value per cell through N-API
//! costs ~6x the whole `JSON.parse`, while building the objects in JS itself
//! from ready-made columns costs ~6% of `JSON.parse`. So Rust hands over
//! whole columns and JS builds the rows (see `src/fast-table.js`):
//!
//! - `#` → `Vec<f64>` (becomes a `Float64Array`)
//! - `?` → `Vec<u8>` 0/1 (becomes a `Uint8Array`)
//! - `$` and `*` with few distinct values → dictionary + `u32` codes
//! - `$` and `*` with many distinct values → one text + UTF-16 offsets
//!   (JS cuts it with `String.prototype.slice`)
//!
//! Nulls (`~` or an empty cell) become a validity bitmap, allocated only when
//! the column has a null. The cast rules and error codes are the same as
//! in the generic parser (`parser.rs`) and the JS parser.

use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};

use crate::error::ParseError;
use crate::parser::{cast_bool, cast_datetime, cast_number, cast_string, check_forbidden_key};
use crate::value::Value;

/// Code that stands for `null` in dictionary columns.
pub const NULL_CODE: u32 = u32::MAX;

/// Above this ratio of distinct values, the dictionary no longer pays off.
const DICT_MAX_RATIO: usize = 4; // distinct <= rows / 4
const DICT_MAX_ENTRIES: usize = 65_536;

#[derive(Debug)]
pub enum TypedColumn {
    Number { values: Vec<f64>, validity: Option<Vec<u8>> },
    Bool { values: Vec<u8>, validity: Option<Vec<u8>> },
    Dict { dict: Vec<String>, codes: Vec<u32> },
    Text { text: String, offsets: Vec<u32>, validity: Option<Vec<u8>> },
}

#[derive(Debug)]
pub struct TypedTable<'a> {
    pub name: &'a str,
    pub columns: Vec<&'a str>,
    pub symbols: Vec<u8>,
    pub row_count: usize,
    pub data: Vec<TypedColumn>,
}

#[inline]
fn trim_spaces(bytes: &[u8]) -> &[u8] {
    let mut start = 0;
    let mut end = bytes.len();
    while start < end && bytes[start] == b' ' { start += 1; }
    while end > start && bytes[end - 1] == b' ' { end -= 1; }
    &bytes[start..end]
}

/// The cell (already without the ' ' at its ends) starts or ends with a space that
/// JS `trim()` removes and `trim_spaces` does not: TAB, `\r`, another control or
/// a Unicode space (U+00A0, U+2028, U+FEFF...). Only looks at the ends, and only decodes
/// when the end byte is not printable ASCII.
#[inline]
fn edge_needs_reference(cell: &[u8]) -> bool {
    let (Some(&first), Some(&last)) = (cell.first(), cell.last()) else { return false };
    let odd = |b: u8| b < 0x20 || b >= 0x80;
    if !odd(first) && !odd(last) { return false; }
    // SAFETY: `cell` is a cut of a &str at ASCII bytes (see the caller).
    let s = unsafe { std::str::from_utf8_unchecked(cell) };
    let js_space = |c: char| c.is_whitespace() || c == '\u{feff}' || c < ' ';
    s.chars().next().is_some_and(js_space) || s.chars().next_back().is_some_and(js_space)
}

#[inline]
fn is_null(cell: &str) -> bool { cell.is_empty() || cell == "~" }

fn utf16_len(s: &str) -> usize {
    if s.is_ascii() { s.len() } else { s.chars().map(char::len_utf16).sum() }
}

/// Seeded FxHash: fast for short keys like rustc's FxHash, with a per-column
/// OS-random seed via `RandomState` to prevent predictable hash collisions.
struct FxHasher(u64);

impl Hasher for FxHasher {
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        const K: u64 = 0x51_7c_c1_b7_27_22_0a_95;
        let mut chunks = bytes.chunks_exact(8);
        for c in &mut chunks {
            let w = u64::from_le_bytes(c.try_into().unwrap());
            self.0 = (self.0.rotate_left(5) ^ w).wrapping_mul(K);
        }
        for &b in chunks.remainder() {
            self.0 = (self.0.rotate_left(5) ^ b as u64).wrapping_mul(K);
        }
    }
    #[inline]
    fn finish(&self) -> u64 { self.0 }
}

#[derive(Clone)]
struct FxBuildHasher(u64);

impl FxBuildHasher {
    fn new() -> Self {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(0x9e37_79b9_7f4a_7c15);
        Self(h.finish())
    }
}

impl BuildHasher for FxBuildHasher {
    type Hasher = FxHasher;
    #[inline]
    fn build_hasher(&self) -> FxHasher { FxHasher(self.0) }
}

type FxMap<K, V> = HashMap<K, V, FxBuildHasher>;

/// Exact powers of 10 as f64 (up to 10^22).
const POW10: [f64; 23] = [
    1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11,
    1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22,
];

/// Fast path for plain numbers (`-?\d+(\.\d+)?`), with the SAME
/// result as `cast_number`:
/// - an integer of up to 18 digits: accumulated in an i64 and converted (like `lexical` i64);
/// - a decimal with up to 15 significant digits: `m / 10^k`, which is correctly
///   rounded because `m < 2^53` and `10^k` is exact (Clinger's fast path).
/// Any other form (exponent, `+`, NaN, too many digits) returns `None` and
/// falls back to the full `cast_number`.
#[inline]
fn fast_number(cell: &str) -> Option<f64> {
    let b = cell.as_bytes();
    let (neg, digits) = match b.first()? {
        b'-' => (true, &b[1..]),
        _ => (false, b),
    };
    if digits.is_empty() { return None; }
    let mut m: u64 = 0;
    let mut frac_digits: usize = 0;
    let mut total: usize = 0;
    let mut seen_dot = false;
    for &c in digits {
        match c {
            b'0'..=b'9' => {
                m = m * 10 + (c - b'0') as u64;
                total += 1;
                if seen_dot { frac_digits += 1; }
                if total > 18 { return None; }
            }
            b'.' if !seen_dot => seen_dot = true,
            _ => return None,
        }
    }
    if !seen_dot {
        let i = m as i64;
        return Some(if neg { (-i) as f64 } else { i as f64 });
    }
    if frac_digits == 0 || total == frac_digits || total > 15 { return None; }
    let f = m as f64 / POW10[frac_digits];
    Some(if neg { -f } else { f })
}

fn located(err: ParseError, line: usize) -> ParseError {
    if err.line == 0 { err.with_location(line, 1, 0) } else { err }
}

/// Converts a text cell (`$` or `*`) already known not to be null.
fn text_cell(symbol: u8, raw: &str) -> Result<std::borrow::Cow<'_, str>, ParseError> {
    // Common case: text with no quotes and no escapes is used as is.
    if symbol == b'$' && !raw.starts_with('"') && memchr::memchr(b'\\', raw.as_bytes()).is_none() {
        return Ok(std::borrow::Cow::Borrowed(raw));
    }
    if symbol == b'*' {
        cast_datetime(raw)?;
        return Ok(std::borrow::Cow::Borrowed(raw));
    }
    match cast_string(raw)? {
        Value::Str(s) => Ok(std::borrow::Cow::Borrowed(s)),
        Value::StrOwned(s) => Ok(std::borrow::Cow::Owned(s)),
        Value::Null => Ok(std::borrow::Cow::Borrowed("")), // unreachable: nulls are filtered out earlier
        _ => unreachable!("cast_string only produces strings"),
    }
}

/// Parses a document whose first block is `@Table` and returns typed
/// columns. Returns `Ok(None)` when the table uses types this path does
/// not cover (`%` Map, `&` Set); the caller should use the generic parser.
pub fn parse_table_typed(input: &str) -> Result<Option<TypedTable<'_>>, ParseError> {
    parse_table_typed_with_limits(input, &TypedLimits::default())
}

/// Limits enforced by the typed path. When any of them is exceeded, the parse
/// returns `Ok(None)` so the reference parser produces the canonical error.
#[derive(Debug, Clone, Copy)]
pub struct TypedLimits {
    pub max_document_bytes: usize,
    pub max_line_length: usize,
    pub max_table_rows: usize,
}

impl Default for TypedLimits {
    /// Same values as `src/core/limits.js` (DEFAULT_LIMITS).
    fn default() -> Self {
        TypedLimits { max_document_bytes: 10 * 1024 * 1024, max_line_length: 65_536, max_table_rows: 100_000 }
    }
}

/// Like [`parse_table_typed`], with explicit limits.
pub fn parse_table_typed_with_limits<'a>(input: &'a str, limits: &TypedLimits) -> Result<Option<TypedTable<'a>>, ParseError> {
    if input.len() > limits.max_document_bytes { return Ok(None); }
    let src = input.as_bytes();
    let mut cursor = 0usize;
    let mut line_no = 0usize;

    let next_line = |cursor: &mut usize, line_no: &mut usize| -> Option<&[u8]> {
        if *cursor >= src.len() { return None; }
        let start = *cursor;
        let end = memchr::memchr(b'\n', &src[start..]).map_or(src.len(), |o| start + o);
        *cursor = if end < src.len() { end + 1 } else { src.len() };
        *line_no += 1;
        let mut e = end;
        if e > start && src[e - 1] == b'\r' { e -= 1; }
        Some(&src[start..e])
    };

    // Header: skip blank lines and comments.
    let header = loop {
        let Some(line) = next_line(&mut cursor, &mut line_no) else { return Ok(None) };
        // The JS lexer measures every line, header and comments included.
        if line.len() > limits.max_line_length { return Ok(None); }
        let line = trim_spaces(line);
        if line.is_empty() || line.starts_with(b"//") { continue; }
        break line;
    };
    if !header.starts_with(b"@Table[") { return Ok(None); }
    let header = std::str::from_utf8(header)
        .map_err(|_| ParseError::new("INVALID_UTF8", "Invalid UTF-8 in the table header"))?;
    let close = header.find(']')
        .ok_or_else(|| ParseError::new("SYNTAX", "Missing ] in @Table").with_location(line_no, 1, 0))?;
    let name = &header[7..close];
    check_forbidden_key(name)?;

    let mut columns = Vec::new();
    let mut symbols = Vec::new();
    for def in header[close + 1..].split('|') {
        let def = def.trim();
        if def.is_empty() { continue; }
        let sym = def.as_bytes()[0];
        match sym {
            b'#' | b'?' | b'$' | b'*' => {}
            b'%' | b'&' => return Ok(None),
            _ => return Ok(None), // let the generic parser produce the canonical error
        }
        // Same as the JS parser (`colDef.substring(1)`): keeps the space after the symbol.
        let col = &def[1..];
        // A `$tags[]` list column (decision 3.8): the JS parser reads it.
        if col.ends_with("[]") { return Ok(None); }
        check_forbidden_key(col)?;
        columns.push(col);
        symbols.push(sym);
    }
    if columns.is_empty() { return Ok(None); }

    let ncols = columns.len();
    let mut builders: Vec<ColumnBuilder> = symbols.iter().map(|&s| ColumnBuilder::new(s)).collect();
    let body = &src[cursor..];
    let mut rows = 0usize;

    // A document with another block after the table (a line starting with '@'):
    // give up now, before converting cells the generic parser would redo.
    for at in memchr::memchr_iter(b'@', body) {
        let line_begin = memchr::memrchr(b'\n', &body[..at]).map_or(0, |p| p + 1);
        if body[line_begin..at].iter().all(|&b| b == b' ') { return Ok(None); }
    }

    // Single pass: every separator ('|' and '\n') in the body is found by
    // memchr2 (SIMD) and each cell is converted straight into its final column.
    let mut line_start = 0usize;     // start of the current line in `body`
    let mut cell_start = 0usize;     // start of the current cell
    let mut col = 0usize;            // the current cell's column
    let mut skip_line = false;       // blank line/comment: skip up to the '\n'
    let mut at_line_start = true;
    let mut seps = memchr::memchr2_iter(b'|', b'\n', body);
    loop {
        if at_line_start {
            // Classify the line by its first non-space character.
            let mut p = line_start;
            while p < body.len() && body[p] == b' ' { p += 1; }
            let rest = &body[p..];
            if rest.is_empty() { break; }
            // Lines the JS lexer does not classify as table lines
            // (directive, assignment, object, blob, close, tab in the
            // indentation) are left to the reference parser.
            match rest[0] {
                b'@' | b'$' | b'#' | b'?' | b'*' | b'%' | b'&' | b'+' | b'>' | b'\t' => return Ok(None),
                b'-' if rest.get(1) == Some(&b'-') => return Ok(None),
                // A lone `\r` at the start of the line is content for JS (the line
                // used to be dropped whole); other control characters also go
                // to the reference.
                b'\r' if rest.get(1) != Some(&b'\n') => return Ok(None),
                c if c < 0x20 && c != b'\n' && c != b'\r' => return Ok(None),
                _ => {}
            }
            skip_line = rest[0] == b'\n' || rest[0] == b'\r' || rest.starts_with(b"//");
            line_no += 1;
            at_line_start = false;
        }
        let (pos, is_newline) = match seps.next() {
            Some(pos) => (pos, body[pos] == b'\n'),
            None => (body.len(), true),
        };
        if skip_line {
            if is_newline {
                if pos - line_start > limits.max_line_length { return Ok(None); }
                line_start = pos + 1;
                cell_start = line_start;
                at_line_start = true;
                skip_line = false;
                if pos >= body.len() { break; }
            }
            continue;
        }
        // `\|` is an escape inside the cell, not a separator: the `$`/`*` cast
        // converts it later, as in the JS parser.
        if !is_newline && crate::scanner::is_escaped(body, pos, cell_start) { continue; }
        let mut end = pos;
        if is_newline && end > cell_start && body[end - 1] == b'\r' { end -= 1; }
        if col < ncols {
            // SAFETY: `input` is a valid &str and the cuts fall on ASCII bytes
            // ('|', '\n', '\r', ' '), so on character boundaries.
            let trimmed = trim_spaces(&body[cell_start..end]);
            // A space only JS removes (NBSP, TAB, `\r`...): Rust used to leave
            // it in the cell (`" x"` instead of `"x"`).
            if edge_needs_reference(trimmed) { return Ok(None); }
            let cell = unsafe { std::str::from_utf8_unchecked(trimmed) };
            builders[col].push(cell, rows).map_err(|e| located(e, line_no))?;
        }
        col += 1;
        cell_start = pos + 1;
        if is_newline {
            if col < ncols {
                return Err(ParseError::new("TABLE_MISSING_COLUMN",
                    format!("Table line has {} columns; expected {}", col, ncols))
                    .with_location(line_no, 1, 0)
                    .with_hint("Make sure the line has all the fields separated by |"));
            }
            if pos - line_start > limits.max_line_length { return Ok(None); }
            rows += 1;
            if rows > limits.max_table_rows { return Ok(None); }
            col = 0;
            line_start = pos + 1;
            at_line_start = true;
            if pos >= body.len() { break; }
        }
    }

    let data = builders.into_iter().map(|b| b.finish(rows)).collect();
    Ok(Some(TypedTable { name, columns, symbols, row_count: rows, data }))
}

/// Builds up one column, cell by cell, during the single pass.
enum ColumnBuilder {
    Number { values: Vec<f64>, validity: Option<Vec<u8>> },
    Bool { values: Vec<u8>, validity: Option<Vec<u8>> },
    Text(TextBuilder),
}

/// Dictionary being built: index by raw value, converted values and codes.
type DictState = (FxMap<Box<str>, u32>, Vec<String>, Vec<u32>);

struct TextBuilder {
    sym: u8,
    /// `Some` while the dictionary pays off; `None` after giving up.
    dict: Option<DictState>,
    text: String,
    offsets: Vec<u32>,
    validity: Option<Vec<u8>>,
    pos: usize,
}

/// Marks `row` as null, allocating the bitmap only at the column's first null.
#[inline]
fn mark_null(validity: &mut Option<Vec<u8>>, row: usize) {
    let v = validity.get_or_insert_with(Vec::new);
    if v.len() < row { v.resize(row, 1); }
    v.push(0);
}

#[inline]
fn finish_validity(validity: Option<Vec<u8>>, rows: usize) -> Option<Vec<u8>> {
    validity.map(|mut v| { v.resize(rows, 1); v })
}

impl ColumnBuilder {
    fn new(sym: u8) -> Self {
        match sym {
            b'#' => ColumnBuilder::Number { values: Vec::new(), validity: None },
            b'?' => ColumnBuilder::Bool { values: Vec::new(), validity: None },
            _ => ColumnBuilder::Text(TextBuilder {
                sym,
                dict: Some((FxMap::with_hasher(FxBuildHasher::new()), Vec::new(), Vec::new())),
                text: String::new(),
                offsets: Vec::new(),
                validity: None,
                pos: 0,
            }),
        }
    }

    #[inline]
    fn push(&mut self, cell: &str, row: usize) -> Result<(), ParseError> {
        match self {
            ColumnBuilder::Number { values, validity } => {
                if is_null(cell) { mark_null(validity, row); values.push(0.0); return Ok(()); }
                let v = match fast_number(cell) {
                    Some(v) => v,
                    None => match cast_number(cell)? {
                        Value::Int(i) => i as f64,
                        Value::Float(f) => f,
                        _ => unreachable!(),
                    },
                };
                values.push(v);
            }
            ColumnBuilder::Bool { values, validity } => {
                if is_null(cell) { mark_null(validity, row); values.push(0); return Ok(()); }
                let b = match cell {
                    "1" => 1,
                    "0" => 0,
                    _ => matches!(cast_bool(cell)?, Value::Bool(true)) as u8,
                };
                values.push(b);
            }
            ColumnBuilder::Text(t) => t.push(cell, row)?,
        }
        Ok(())
    }

    fn finish(self, rows: usize) -> TypedColumn {
        match self {
            ColumnBuilder::Number { values, validity } =>
                TypedColumn::Number { values, validity: finish_validity(validity, rows) },
            ColumnBuilder::Bool { values, validity } =>
                TypedColumn::Bool { values, validity: finish_validity(validity, rows) },
            ColumnBuilder::Text(t) => t.finish(rows),
        }
    }
}

impl TextBuilder {
    #[inline]
    fn push(&mut self, cell: &str, row: usize) -> Result<(), ParseError> {
        if let Some((index, dict, codes)) = &mut self.dict {
            if is_null(cell) { codes.push(NULL_CODE); return Ok(()); }
            if let Some(&code) = index.get(cell) { codes.push(code); return Ok(()); }
            // Give up on the dictionary early for high-cardinality columns.
            // (more than half of the rows seen with a new value = high cardinality)
            let too_many = dict.len() >= DICT_MAX_ENTRIES
                || (dict.len() >= 64 && dict.len() * 2 > row);
            if !too_many {
                let value = text_cell(self.sym, cell)?.into_owned();
                let code = dict.len() as u32;
                dict.push(value);
                index.insert(cell.into(), code);
                codes.push(code);
                return Ok(());
            }
            self.spill_dict(row);
        }
        self.offsets.push(self.pos as u32);
        if is_null(cell) { mark_null(&mut self.validity, row); return Ok(()); }
        let value = text_cell(self.sym, cell)?;
        self.pos += utf16_len(&value);
        self.text.push_str(&value);
        Ok(())
    }

    /// Converts what the dictionary has gathered so far into text + offsets.
    fn spill_dict(&mut self, rows: usize) {
        let Some((_, dict, codes)) = self.dict.take() else { return };
        let lens: Vec<usize> = dict.iter().map(|s| utf16_len(s)).collect();
        self.offsets.reserve(rows + 1);
        for (r, &code) in codes.iter().enumerate() {
            self.offsets.push(self.pos as u32);
            if code == NULL_CODE { mark_null(&mut self.validity, r); continue; }
            self.text.push_str(&dict[code as usize]);
            self.pos += lens[code as usize];
        }
    }

    fn finish(mut self, rows: usize) -> TypedColumn {
        let keep_dict = matches!(&self.dict,
            Some((_, dict, _)) if rows >= 8 && dict.len() * DICT_MAX_RATIO <= rows);
        if keep_dict {
            let (_, dict, codes) = self.dict.take().unwrap();
            return TypedColumn::Dict { dict, codes };
        }
        self.spill_dict(rows);
        self.offsets.push(self.pos as u32);
        TypedColumn::Text { text: self.text, offsets: self.offsets, validity: finish_validity(self.validity, rows) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table(input: &str) -> TypedTable<'_> {
        parse_table_typed(input).unwrap().expect("should use the typed path")
    }

    #[test]
    fn number_bool_and_nulls() {
        let t = table("@Table[t] #a | ?b\n1 | 1\n~ | 0\n2.5 |\n");
        assert_eq!(t.row_count, 3);
        match &t.data[0] {
            TypedColumn::Number { values, validity } => {
                assert_eq!(values, &vec![1.0, 0.0, 2.5]);
                assert_eq!(validity.as_deref(), Some(&[1u8, 0, 1][..]));
            }
            other => panic!("{other:?}"),
        }
        match &t.data[1] {
            TypedColumn::Bool { values, validity } => {
                assert_eq!(values, &vec![1, 0, 0]);
                assert_eq!(validity.as_deref(), Some(&[1u8, 1, 0][..]));
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn low_cardinality_text_uses_dictionary() {
        let mut s = String::from("@Table[t] $city\n");
        for i in 0..40 { s.push_str(if i % 2 == 0 { "São Paulo\n" } else { "Recife\n" }); }
        s.push_str("~\n");
        let t = table(&s);
        match &t.data[0] {
            TypedColumn::Dict { dict, codes } => {
                assert_eq!(dict, &vec!["São Paulo".to_string(), "Recife".to_string()]);
                assert_eq!(codes[0], 0);
                assert_eq!(codes[1], 1);
                assert_eq!(*codes.last().unwrap(), NULL_CODE);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn escaped_pipe_stays_in_cell() {
        let t = table(concat!("@Table[t] $s | #n\n", r"x\|y | 1", "\n", r"a\\| 2", "\n"));
        assert_eq!(t.row_count, 2);
        match &t.data[1] {
            TypedColumn::Number { values, .. } => assert_eq!(values, &vec![1.0, 2.0]),
            other => panic!("{other:?}"),
        }
        let texts: Vec<String> = match &t.data[0] {
            TypedColumn::Dict { dict, codes } => codes.iter().map(|&c| dict[c as usize].clone()).collect(),
            TypedColumn::Text { text, offsets, .. } => {
                let u: Vec<u16> = text.encode_utf16().collect();
                offsets.windows(2).map(|w| String::from_utf16(&u[w[0] as usize..w[1] as usize]).unwrap()).collect()
            }
            other => panic!("{other:?}"),
        };
        assert_eq!(texts, vec!["x|y".to_string(), "a\\".to_string()]);
    }

    #[test]
    fn high_cardinality_text_uses_utf16_offsets() {
        let t = table("@Table[t] $n\nJoão\nação\nx\n");
        match &t.data[0] {
            TypedColumn::Text { text, offsets, validity } => {
                assert_eq!(text, "Joãoaçãox");
                assert_eq!(offsets, &vec![0, 4, 8, 9]);
                assert!(validity.is_none());
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn fast_number_matches_cast_number() {
        let cases = ["0", "-0", "7", "007", "-42", "123456789012345678", "1234567890123456789",
            "3.14", "-0.5", "-0.0", "200.84", "0.1", "1.", ".5", "1e3", "-1.5E-3",
            "123456789.012345", "1.0000000000000002", "99999999999999999.9"];
        for c in cases {
            let slow = match cast_number(c) {
                Ok(Value::Int(i)) => Some(i as f64),
                Ok(Value::Float(f)) => Some(f),
                _ => None,
            };
            if let Some(fast) = fast_number(c) {
                assert_eq!(Some(fast.to_bits()), slow.map(f64::to_bits), "case {c}");
            }
        }
    }

    #[test]
    fn errors_carry_line_numbers() {
        let err = parse_table_typed("@Table[t] #a\n1\nabc\n").unwrap_err();
        assert_eq!(err.code, "INVALID_NUMBER");
        assert_eq!(err.line, 3);
        let err = parse_table_typed("@Table[t] #a | #b\n1 | 2\n3\n").unwrap_err();
        assert_eq!(err.code, "TABLE_MISSING_COLUMN");
        assert_eq!(err.line, 3);
    }

    #[test]
    fn limits_fall_back() {
        let tight = TypedLimits { max_document_bytes: 1000, max_line_length: 12, max_table_rows: 2 };
        assert!(parse_table_typed_with_limits("@Table[t] #a\n1\n2\n3\n", &tight).unwrap().is_none());
        assert!(parse_table_typed_with_limits("@Table[t] $a\n1234567890123\n", &tight).unwrap().is_none());
        assert!(parse_table_typed_with_limits("@Table[t] #a\n1\n2\n", &tight).unwrap().is_some());
        // The header and comments count too, as in the JS lexer.
        assert!(parse_table_typed_with_limits("@Table[t] #abcdef\n1\n", &tight).unwrap().is_none());
        assert!(parse_table_typed_with_limits("@Table[t] #a\n// a long comment\n1\n", &tight).unwrap().is_none());
    }

    #[test]
    fn unsupported_shapes_fall_back() {
        assert!(parse_table_typed("@Struct[x]\n  #a = 1\n").unwrap().is_none());
        assert!(parse_table_typed("@Table[t] %m\na:1\n").unwrap().is_none());
        assert!(parse_table_typed("@Table[t] #a\n1\n@Struct[x]\n  #b = 2\n").unwrap().is_none());
    }

    /// A lone `\r` at the start of the line and spaces only JS `trim()` removes
    /// go to the reference parser (before: the line was dropped, `" x"`).
    #[test]
    fn js_only_spaces_fall_back() {
        for input in [
            "@Table[t] ?id\n\r0\n1\n",
            "@Table[t] $a\n\u{a0}x\n",
            "@Table[t] $a\nx\u{a0}\n",
            "@Table[t] $a|#n\nx\t|1\n",
            "@Table[t] $a\n\u{2028}x\n",
            "@Table[t] $a\nx\u{feff}\n",
            "@Table[t] $a\nx\n\t\n",
        ] {
            assert!(parse_table_typed(input).unwrap().is_none(), "{:?}", input);
        }
        // CRLF, `\r` in the middle of the text and common non-ASCII stay on the fast path.
        assert_eq!(table("@Table[t] $a\r\nx\r\ny\r\n").row_count, 2);
        assert_eq!(table("@Table[t] $a\nx\ry\n").row_count, 1);
        assert_eq!(table("@Table[t] $a\nSão Paulo\n😀\n").row_count, 2);
    }
}
