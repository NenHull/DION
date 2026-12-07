//! DION parse error: the canonical error, with its location

/// A DION parse error with code, message, line, column, offset and hint.
#[derive(Debug, Clone)]
pub struct ParseError {
    pub code: &'static str,
    pub message: String,
    pub line: usize,
    pub column: usize,
    pub offset: usize,
    pub hint: Option<String>,
}

impl ParseError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        ParseError {
            code,
            message: message.into(),
            line: 0,
            column: 0,
            offset: 0,
            hint: None,
        }
    }

    pub fn with_location(mut self, line: usize, column: usize, offset: usize) -> Self {
        self.line = line;
        self.column = column;
        self.offset = offset;
        self
    }

    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }
}

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {} (line {}, col {})", self.code, self.message, self.line, self.column)?;
        if let Some(h) = &self.hint {
            write!(f, " (hint: {})", h)?;
        }
        Ok(())
    }
}

impl std::error::Error for ParseError {}

/// Turns a ParseError into a plain String for the N-API bindings.
impl From<ParseError> for String {
    fn from(e: ParseError) -> String {
        e.to_string()
    }
}
