//! "Skeleton" matching for documents with a repeated shape.
//!
//! The shape is learned in JS (src/shape-cache.js) from a reference parse:
//! everything that is not a value (keys, symbols, indentation, comments, line
//! breaks) becomes a sequence of pieces. Here we only check, over the UTF-16
//! text (the same unit as `String.prototype.slice` indices), that each piece is
//! identical, pull out each value with the JS lexer's rule and convert the
//! trivial cases. Anything else is marked `SLOW` and JS converts it with the
//! reference `castValue`.
//!
//! Borrowed ideas: simdjson (a flat tape of values plus string offsets),
//! msgpackr (structures reused across messages) and VM inline caches (test
//! known shapes and fall back to the generic path when they change).

/// Numeric value in `nums[k]`.
pub const KIND_NUMBER: u8 = 0;
/// Boolean in `nums[k]` (1.0 = true, 0.0 = false).
pub const KIND_BOOL: u8 = 1;
/// Plain text: `offs[2k]..offs[2k+1]` in the original text.
pub const KIND_TEXT: u8 = 3;
/// Needs the reference (JS) conversion: the raw piece is in `offs`.
pub const KIND_SLOW: u8 = 4;

/// The shape learned from a document.
#[derive(Debug, Clone)]
pub struct Shape {
    /// All the skeleton pieces, concatenated.
    pub pattern: Vec<u16>,
    /// End (exclusive) of each piece in `pattern`; `count + 1` entries
    /// (the last one is the final piece, after the last value).
    pub ends: Vec<u32>,
    /// Type symbol of each value (`$ # ? * % &`).
    pub symbols: Vec<u8>,
    /// Longest allowed rest of the line after the end of the piece
    /// (maxLineLength minus the line's constant prefix).
    pub line_limits: Vec<i32>,
}

impl Shape {
    pub fn slots(&self) -> usize { self.symbols.len() }
}

/// Whitespace as JS `String.prototype.trim` sees it.
#[inline]
fn is_js_whitespace(c: u16) -> bool {
    matches!(c,
        0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A
        | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

const POW10: [f64; 16] = [1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15];

/// A plain decimal number (`-?\d+(\.\d+)?`, up to 15 digits) with the same
/// result as JS `parseNumber` (`Number(s)`, with -0 normalized to 0).
/// `m / 10^k` is correctly rounded because `m < 2^53` and `10^k` is exact.
#[inline]
fn simple_number(v: &[u16]) -> Option<f64> {
    let (neg, digits) = match v.first()? {
        b if *b == b'-' as u16 => (true, &v[1..]),
        _ => (false, v),
    };
    if digits.is_empty() || digits.len() > 16 { return None; }
    let mut m: u64 = 0;
    let mut frac: usize = 0;
    let mut total: usize = 0;
    let mut dot = false;
    for &c in digits {
        if (b'0' as u16..=b'9' as u16).contains(&c) {
            m = m * 10 + (c - b'0' as u16) as u64;
            total += 1;
            if dot { frac += 1; }
        } else if c == b'.' as u16 && !dot {
            dot = true;
        } else {
            return None;
        }
    }
    if total == 0 || total > 15 || (dot && (frac == 0 || frac == total)) { return None; }
    let x = if dot { m as f64 / POW10[frac] } else { m as f64 };
    let x = if neg { -x } else { x };
    Some(if x == 0.0 { 0.0 } else { x })
}

/// Classifies and converts a trivial value; the rest is left to JS.
#[inline]
fn classify(symbol: u8, v: &[u16], k: usize, kinds: &mut [u8], nums: &mut [f64]) {
    let kind = match symbol {
        b'#' => match simple_number(v) {
            Some(x) => { nums[k] = x; KIND_NUMBER }
            None => KIND_SLOW,
        },
        b'?' => match v {
            [c] if *c == b'1' as u16 => { nums[k] = 1.0; KIND_BOOL }
            [c] if *c == b'0' as u16 => { nums[k] = 0.0; KIND_BOOL }
            _ => KIND_SLOW,
        },
        b'$' => {
            // Text used as is: no leading quote, no escape, not `~` (null)
            // and no space at either end (castValue trims).
            let simple = match (v.first(), v.last()) {
                (None, _) => true,
                // `[` may open an inline array: castAssignment handles it.
                (Some(&first), Some(&last)) => first != b'"' as u16
                    && first != b'[' as u16
                    && !is_js_whitespace(first) && !is_js_whitespace(last)
                    && !(v.len() == 1 && first == b'~' as u16)
                    && !v.contains(&(b'\\' as u16)),
                _ => false,
            };
            if simple { KIND_TEXT } else { KIND_SLOW }
        }
        _ => KIND_SLOW,
    };
    kinds[k] = kind;
}

/// Checks `text` against `shape`. On a match, fills `kinds`, `nums` and
/// `offs` (2 per value) and returns `true`. Any difference in the skeleton,
/// or a line that is too long, returns `false` (the caller uses the reference
/// parser). The buffers need at least `shape.slots()` positions (twice that
/// in `offs`).
pub fn match_shape(shape: &Shape, text: &[u16], kinds: &mut [u8], nums: &mut [f64], offs: &mut [u32]) -> bool {
    let n = text.len();
    let count = shape.slots();
    if kinds.len() < count || nums.len() < count || offs.len() < 2 * count { return false; }
    let mut p = 0usize;
    let mut j = 0usize;
    for k in 0..count {
        let end = shape.ends[k] as usize;
        let seg = &shape.pattern[j..end];
        if p + seg.len() > n || text[p..p + seg.len()] != *seg { return false; }
        p += seg.len();
        j = end;
        // JS lexer rules: skip one space after "=", read up to '\n',
        // drop the '\r' of CRLF and apply maxLineLength.
        let q = if p < n && text[p] == b' ' as u16 { p + 1 } else { p };
        let e = text[q..].iter().position(|&c| c == b'\n' as u16).map_or(n, |o| q + o);
        if (e - p) as i64 > shape.line_limits[k] as i64 { return false; }
        let ve = if e > q && text[e - 1] == b'\r' as u16 { e - 1 } else { e };
        offs[2 * k] = q as u32;
        offs[2 * k + 1] = ve as u32;
        classify(shape.symbols[k], &text[q..ve], k, kinds, nums);
        p = ve;
    }
    let tail = &shape.pattern[j..shape.ends[count] as usize];
    n - p == tail.len() && text[p..] == *tail
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u16s(s: &str) -> Vec<u16> { s.encode_utf16().collect() }

    fn shape(segments: &[&str], symbols: &str) -> Shape {
        let mut pattern = Vec::new();
        let mut ends = Vec::new();
        for s in segments { pattern.extend(u16s(s)); ends.push(pattern.len() as u32); }
        Shape { pattern, ends, symbols: symbols.bytes().collect(), line_limits: vec![1000; symbols.len()] }
    }

    #[test]
    fn matches_and_classifies() {
        let sh = shape(&["@Struct[a]\n  #n =", "\n  $s =", "\n  ?b =", "\n"], "#$?");
        let text = u16s("@Struct[a]\n  #n = -0\n  $s = João\r\n  ?b = 1\n");
        let (mut k, mut n, mut o) = ([9u8; 3], [0f64; 3], [0u32; 6]);
        // the piece "\n  ?b =" does not match "\r\n  ?b =": a different skeleton
        assert!(!match_shape(&sh, &text, &mut k, &mut n, &mut o));
        let text = u16s("@Struct[a]\n  #n = -0\n  $s = João\n  ?b = 1\n");
        assert!(match_shape(&sh, &text, &mut k, &mut n, &mut o));
        assert_eq!(k, [KIND_NUMBER, KIND_TEXT, KIND_BOOL]);
        assert_eq!(n[0].to_bits(), 0f64.to_bits()); // -0 normalized
        assert_eq!(&text[o[2] as usize..o[3] as usize], &u16s("João")[..]);
        assert_eq!(n[2], 1.0);
    }

    #[test]
    fn slow_cases_are_deferred() {
        let sh = shape(&["#a =", "\n$b =", "\n$c =", "\n$d =", "\n"], "#$$$");
        let text = u16s("#a = 1e3\n$b = \"q\"\n$c = ~\n$d = a\\nb\n");
        let (mut k, mut n, mut o) = ([9u8; 4], [0f64; 4], [0u32; 8]);
        assert!(match_shape(&sh, &text, &mut k, &mut n, &mut o));
        assert_eq!(k, [KIND_SLOW; 4]);
    }

    #[test]
    fn simple_number_matches_js_number() {
        for (s, v) in [("0", 0.0), ("-0", 0.0), ("007", 7.0), ("3.14", 3.14), ("-0.5", -0.5), ("200.84", 200.84)] {
            assert_eq!(simple_number(&u16s(s)).map(f64::to_bits), Some(f64::to_bits(v)), "{s}");
        }
        for s in ["", "-", "1.", ".5", "1e3", "+1", "1.2.3", "1234567890123456"] {
            assert_eq!(simple_number(&u16s(s)), None, "{s}");
        }
    }

    #[test]
    fn line_limit_and_tail() {
        let mut sh = shape(&["#a =", "\n"], "#");
        let text = u16s("#a = 12345\n");
        let (mut k, mut n, mut o) = ([0u8; 1], [0f64; 1], [0u32; 2]);
        assert!(match_shape(&sh, &text, &mut k, &mut n, &mut o));
        sh.line_limits[0] = 3;
        assert!(!match_shape(&sh, &text, &mut k, &mut n, &mut o));
        sh.line_limits[0] = 1000;
        assert!(!match_shape(&sh, &u16s("#a = 1\n\n"), &mut k, &mut n, &mut o));
    }
}
