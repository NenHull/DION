//! DION scanner: a single-pass, zero-copy reader over &[u8]
//!
//! The scanner moves byte by byte without calling split() or building substrings.
//! It returns &'a [u8] slices straight from the input buffer.

use crate::error::ParseError;

/// A single-pass scanner over an immutable UTF-8 buffer.
pub struct Scanner<'a> {
    pub src: &'a [u8],
    pub pos: usize,
    pub line: usize,
    pub column: usize,
}

impl<'a> Scanner<'a> {
    /// Creates a scanner over the given buffer.
    pub fn new(src: &'a [u8]) -> Self {
        Scanner { src, pos: 0, line: 1, column: 1 }
    }

    /// The current byte, without advancing. None at EOF.
    #[inline]
    pub fn peek(&self) -> Option<u8> {
        self.src.get(self.pos).copied()
    }

    /// The byte at pos+offset, without advancing.
    #[inline]
    pub fn peek_at(&self, offset: usize) -> Option<u8> {
        self.src.get(self.pos + offset).copied()
    }

    /// Advances one byte and updates line/column. Returns the consumed byte.
    #[inline]
    pub fn advance(&mut self) -> Option<u8> {
        let ch = self.src.get(self.pos).copied()?;
        self.pos += 1;
        if ch == b'\n' {
            self.line += 1;
            self.column = 1;
        } else {
            self.column += 1;
        }
        Some(ch)
    }

    /// True at the end of the buffer.
    #[inline]
    pub fn is_eof(&self) -> bool {
        self.pos >= self.src.len()
    }

    /// Snapshot of the current position (line, column, offset).
    #[inline]
    pub fn snapshot(&self) -> (usize, usize, usize) {
        (self.line, self.column, self.pos)
    }

    /// Reads to the end of the line and returns a zero-copy slice (without the \n).
    /// Moves the cursor past the \n.
    ///
    /// Finds the `\n` with `memchr` (SIMD search) instead of a byte loop, which
    /// pays off on long lines (tables).
    pub fn read_line(&mut self) -> &'a [u8] {
        let start = self.pos;
        let line_end = match memchr::memchr(b'\n', &self.src[self.pos..]) {
            Some(offset) => self.pos + offset,
            None => self.src.len(),
        };
        self.column += line_end - self.pos;
        self.pos = line_end;

        // Drop the \r before \n (CRLF)
        let mut end = self.pos;
        if end > start && self.src[end - 1] == b'\r' {
            end -= 1;
        }
        // Consume the \n
        if self.pos < self.src.len() {
            self.pos += 1;
            self.line += 1;
            self.column = 1;
        }
        &self.src[start..end]
    }

    /// Skips spaces and tabs at the current position (without changing line).
    pub fn skip_whitespace_inline(&mut self) {
        while let Some(ch) = self.peek() {
            if ch == b' ' || ch == b'\t' {
                self.advance();
            } else {
                break;
            }
        }
    }

    /// Counts indentation spaces without moving the cursor.
    pub fn peek_indent(&self) -> usize {
        let mut i = self.pos;
        let mut count = 0;
        while i < self.src.len() && self.src[i] == b' ' {
            count += 1;
            i += 1;
        }
        count
    }

    /// Reads the slice as a UTF-8 &str. Errors if it is invalid.
    pub fn as_str(slice: &[u8]) -> Result<&str, ParseError> {
        std::str::from_utf8(slice)
            .map_err(|_| ParseError::new("INVALID_UTF8", "Invalid UTF-8 sequence in the input"))
    }

    /// Trims spaces from a &[u8] slice (returns a sub-slice, no allocation).
    pub fn trim(slice: &'a [u8]) -> &'a [u8] {
        let mut start = 0;
        let mut end = slice.len();
        while start < end && slice[start] == b' ' { start += 1; }
        while end > start && slice[end - 1] == b' ' { end -= 1; }
        &slice[start..end]
    }

    /// Splits a slice on b'|' and returns an iterator of trimmed sub-slices.
    /// No allocation: it iterates over the original slice.
    pub fn split_pipe(line: &'a [u8]) -> SplitPipe<'a> {
        SplitPipe { src: line, pos: 0 }
    }
}

/// `true` if the byte at `pos` is escaped: preceded by an odd number of `\`
/// since `floor`. So `\|` is an escape and `\\|` is an escaped backslash plus a separator.
#[inline]
pub fn is_escaped(bytes: &[u8], pos: usize, floor: usize) -> bool {
    let mut n = 0;
    let mut i = pos;
    while i > floor && bytes[i - 1] == b'\\' { n += 1; i -= 1; }
    n & 1 == 1
}

/// Position of the next unescaped `|` in `bytes[from..]`, or `bytes.len()`.
#[inline]
pub fn find_cell_end(bytes: &[u8], from: usize) -> usize {
    let mut at = from;
    while let Some(offset) = memchr::memchr(b'|', &bytes[at..]) {
        let pos = at + offset;
        if !is_escaped(bytes, pos, from) { return pos; }
        at = pos + 1;
    }
    bytes.len()
}

/// Zero-copy iterator that splits on '|' (skipping `\|`) and trims inline.
pub struct SplitPipe<'a> {
    src: &'a [u8],
    pos: usize,
}

impl<'a> Iterator for SplitPipe<'a> {
    type Item = &'a [u8];

    fn next(&mut self) -> Option<Self::Item> {
        if self.pos > self.src.len() {
            return None;
        }
        let start = self.pos;
        // Next unescaped '|' or the end; memchr uses SIMD internally.
        let end = find_cell_end(self.src, self.pos);
        // Step past the '|'
        if end < self.src.len() {
            self.pos = end + 1;
        } else {
            // Mark as exhausted after this iteration
            self.pos = self.src.len() + 1;
        }
        Some(Scanner::trim(&self.src[start..end]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_read_line_zero_copy() {
        let input = b"@Table[users] $name | #age\nMaria | 28\n";
        let mut sc = Scanner::new(input);
        let line = sc.read_line();
        assert_eq!(line, b"@Table[users] $name | #age");
        assert_eq!(sc.line, 2);
    }

    #[test]
    fn test_split_pipe_trim() {
        let line = b"  Maria  |  28  |  1  ";
        let cells: Vec<_> = Scanner::split_pipe(line)
            .map(|s| std::str::from_utf8(s).unwrap())
            .collect();
        assert_eq!(cells, vec!["Maria", "28", "1"]);
    }

    #[test]
    fn test_split_pipe_escape() {
        // `\|` stays in the cell; `\\|` is an escaped backslash followed by a separator.
        let line = br"x\|y | a\\| \|\| | z";
        let cells: Vec<_> = Scanner::split_pipe(line)
            .map(|s| std::str::from_utf8(s).unwrap())
            .collect();
        assert_eq!(cells, vec![r"x\|y", r"a\\", r"\|\|", "z"]);
    }

    #[test]
    fn test_peek_indent() {
        let input = b"    $name = value\n";
        let sc = Scanner::new(input);
        assert_eq!(sc.peek_indent(), 4);
    }
}
