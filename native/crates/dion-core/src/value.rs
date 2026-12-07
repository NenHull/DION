//! DION Value: the core data model, in Rust
//!
//! Core types: Null, Bool, Int, Float, Str, Array, Map, Table, DateTime, Blob.
//! Rare types (Set, UUID, Decimal, BigInt) are extensions stored as a tagged Str.

/// A DION value: the union of every type in the data model.
///
/// The 'a lifetime keeps zero-copy references to the original input when it
/// can. Strings with escapes use `StrOwned(String)`.
#[derive(Debug, Clone)]
pub enum Value<'a> {
    /// `~`: explicit null
    Null,
    /// `?field = 1|0`
    Bool(bool),
    /// `#field = 42` (integer)
    Int(i64),
    /// `#field = 3.14` (float)
    Float(f64),
    /// `$field = value`: a zero-copy slice of the input
    Str(&'a str),
    /// `$field = value with \escape`: an owned string after unescaping
    StrOwned(String),
    /// Arrays inline `[a, b, c]`
    Array(Vec<Value<'a>>),
    /// @Struct objects: an ordered list of pairs (keeps insertion order)
    Map(Vec<(&'a str, Value<'a>)>),
    /// `*field = 2026-07-30T14:00:00Z`: keeps the original RFC 3339 string
    DateTime(&'a str),
    /// `@Blob[name]`: raw bytes
    Blob(Vec<u8>),
}

impl<'a> Value<'a> {
    /// True if the value is Null.
    pub fn is_null(&self) -> bool {
        matches!(self, Value::Null)
    }

    /// As a bool, if it is one.
    pub fn as_bool(&self) -> Option<bool> {
        if let Value::Bool(b) = self { Some(*b) } else { None }
    }

    /// As an i64, if it is one.
    pub fn as_int(&self) -> Option<i64> {
        if let Value::Int(i) = self { Some(*i) } else { None }
    }

    /// As an f64 (Int or Float).
    pub fn as_float(&self) -> Option<f64> {
        match self {
            Value::Float(f) => Some(*f),
            Value::Int(i) => Some(*i as f64),
            _ => None,
        }
    }

    /// As a &str, if it is one (Str or StrOwned).
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s),
            Value::StrOwned(s) => Some(s.as_str()),
            Value::DateTime(s) => Some(s),
            _ => None,
        }
    }

    /// Type name for error messages.
    pub fn type_name(&self) -> &'static str {
        match self {
            Value::Null      => "null",
            Value::Bool(_)   => "bool",
            Value::Int(_)    => "int",
            Value::Float(_)  => "float",
            Value::Str(_)    => "string",
            Value::StrOwned(_) => "string",
            Value::Array(_)  => "array",
            Value::Map(_)    => "map",
            Value::DateTime(_) => "datetime",
            Value::Blob(_)   => "blob",
        }
    }
}

/// A whole DION document after parsing.
#[derive(Debug, Clone)]
pub struct Document<'a> {
    pub metadata: DocumentMetadata<'a>,
    pub data: Vec<(&'a str, Value<'a>)>,  // keeps insertion order
    /// `@Model` blocks in declaration order. The Node binding exposes them in
    /// `data` as `__model__<name>`, the same contract as the JS parser.
    pub models: Vec<Model<'a>>,
}

/// A `@Model[name]` block: a structural declaration for code generation.
#[derive(Debug, Clone)]
pub struct Model<'a> {
    pub name: &'a str,
    pub fields: Vec<ModelField<'a>>,
}

/// A `@Model` field: `$name`, `#age`, `$tags[]`.
#[derive(Debug, Clone)]
pub struct ModelField<'a> {
    pub name: &'a str,
    /// Type symbol: one of `$ # ? * % &`.
    pub symbol: u8,
    pub is_array: bool,
}

/// DION transport metadata (@Route, @Sign, @Nonce, @Schema, @Encrypt).
#[derive(Debug, Clone, Default)]
pub struct DocumentMetadata<'a> {
    pub route: Option<Vec<(&'a str, Value<'a>)>>,
    pub sign: Option<SignMetadata<'a>>,
    pub encrypt: Option<EncryptMetadata<'a>>,
    /// `@Nonce[instant] id`: against replay.
    pub nonce: Option<NonceMetadata<'a>>,
    /// `@Schema[Model] fingerprint`, in order; when a model repeats, the last one wins.
    pub schema: Vec<(&'a str, &'a str)>,
}

#[derive(Debug, Clone)]
pub struct NonceMetadata<'a> {
    pub time: &'a str,
    pub id: &'a str,
}

#[derive(Debug, Clone)]
pub struct SignMetadata<'a> {
    pub algo: &'a str,
    pub hash: &'a str,
}

#[derive(Debug, Clone)]
pub struct EncryptMetadata<'a> {
    pub algo: &'a str,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_value_type_name() {
        assert_eq!(Value::Null.type_name(), "null");
        assert_eq!(Value::Bool(true).type_name(), "bool");
        assert_eq!(Value::Int(42).type_name(), "int");
        assert_eq!(Value::Float(3.14).type_name(), "float");
        assert_eq!(Value::Str("hello").type_name(), "string");
        assert_eq!(Value::DateTime("2026-07-30T00:00:00Z").type_name(), "datetime");
    }

    #[test]
    fn test_value_conversions() {
        let v = Value::Int(7);
        assert_eq!(v.as_int(), Some(7));
        assert_eq!(v.as_float(), Some(7.0));
        assert_eq!(v.as_bool(), None);

        let s = Value::Str("hello");
        assert_eq!(s.as_str(), Some("hello"));
    }
}
