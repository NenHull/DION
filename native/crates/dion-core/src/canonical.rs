//! DION canonical stringifier, in Rust
//!
//! Produces a canonical, deterministic .dion text from a Value.

use crate::value::{Document, Value};

/// Serializes a whole DION document as canonical text.
pub fn stringify_document(doc: &Document<'_>) -> String {
    let mut out = String::new();

    // Transport metadata
    if let Some(route) = &doc.metadata.route {
        out.push_str("@Route[request]\n");
        for (k, v) in route {
            stringify_field(&mut out, k, v, 0);
        }
    }
    if let Some(nonce) = &doc.metadata.nonce {
        out.push_str(&format!("@Nonce[{}] {}\n", nonce.time, nonce.id));
    }
    let mut schema: Vec<&(&str, &str)> = doc.metadata.schema.iter().collect();
    schema.sort_by(|a, b| a.0.cmp(b.0));
    for (name, fingerprint) in schema {
        out.push_str(&format!("@Schema[{}] {}\n", name, fingerprint));
    }
    if let Some(sign) = &doc.metadata.sign {
        out.push_str(&format!("@Sign[{}] {}\n", sign.algo, sign.hash));
    }
    if let Some(enc) = &doc.metadata.encrypt {
        out.push_str(&format!("@Encrypt[{}]\n", enc.algo));
    }

    // Models (same place as in the JS stringifier: before the data)
    for model in &doc.models {
        out.push_str(&format!("@Model[{}]
", model.name));
        for f in &model.fields {
            out.push_str(&format!("  {}{}{}
", f.symbol as char, f.name, if f.is_array { "[]" } else { "" }));
        }
    }

    // Data
    for (name, val) in &doc.data {
        match val {
            Value::Map(fields) => {
                out.push_str(&format!("@Struct[{}]\n", name));
                for (k, v) in fields {
                    stringify_field(&mut out, k, v, 0);
                }
            }
            Value::Array(rows) => {
                // Is it a table? (rows are Maps with the same keys)
                if let Some(schema) = detect_table_schema(rows) {
                    stringify_table_block(&mut out, name, rows, &schema);
                } else {
                    // Any other array becomes a text blob
                    out.push_str(&format!("@Blob[{}]\n", name));
                    for row in rows {
                        if let Some(s) = row.as_str() {
                            out.push_str(&format!("> {}\n", s));
                        }
                    }
                }
            }
            Value::Blob(bytes) => {
                out.push_str(&format!("@Blob[{}]\n", name));
                if let Ok(s) = std::str::from_utf8(bytes) {
                    for line in s.lines() {
                        out.push_str(&format!("> {}\n", line));
                    }
                }
            }
            _ => {
                // A plain value at the top level goes inside a @Struct
                out.push_str(&format!("@Struct[{}]\n", name));
                stringify_field(&mut out, name, val, 0);
            }
        }
    }

    out
}

/// Serializes one field in @Struct form.
fn stringify_field(out: &mut String, key: &str, val: &Value<'_>, indent: usize) {
    let pad = " ".repeat(indent);
    match val {
        Value::Null           => out.push_str(&format!("{}${}  = ~\n", pad, key)),
        Value::Bool(true)     => out.push_str(&format!("{}?{} = 1\n", pad, key)),
        Value::Bool(false)    => out.push_str(&format!("{}?{} = 0\n", pad, key)),
        Value::Int(i)         => out.push_str(&format!("{}#{} = {}\n", pad, key, i)),
        Value::Float(f)       => out.push_str(&format!("{}#{} = {}\n", pad, key, format_float(*f))),
        Value::Str(s)         => out.push_str(&format!("{}${} = {}\n", pad, key, escape_str(s))),
        Value::StrOwned(s)    => out.push_str(&format!("{}${} = {}\n", pad, key, escape_str(s))),
        Value::DateTime(s)    => out.push_str(&format!("{}*{} = {}\n", pad, key, s)),
        Value::Map(fields) => {
            out.push_str(&format!("{}+{}:\n", pad, key));
            for (k, v) in fields {
                stringify_field(out, k, v, indent + 2);
            }
        }
        Value::Array(items) => {
            // Inline list: the symbol comes from the first non-null item (`#`, `?`,
            // `*` or `$`); `~` is null. A list of nulls only goes out as `#`.
            let sym = items.iter().find(|v| !v.is_null()).map_or(
                if items.is_empty() { b'$' } else { b'#' }, value_to_symbol);
            let items_str: Vec<String> = items.iter().map(|v| match v {
                Value::Null => "~".to_string(),
                Value::Bool(b) => (if *b { "1" } else { "0" }).to_string(),
                Value::Int(i) => i.to_string(),
                Value::Float(f) => format_float(*f),
                Value::DateTime(s) => s.to_string(),
                other => other.as_str().map(escape_item).unwrap_or_default(),
            }).collect();
            out.push_str(&format!("{}{}{} = [{}]\n", pad, sym as char, key, items_str.join(", ")));
        }
        Value::Blob(_) => {} // Blobs are not nested in a @Struct
    }
}

/// Whether an array of Values is tabular (all Maps with the same keys in the same order).
fn detect_table_schema<'a>(rows: &'a [Value<'a>]) -> Option<Vec<(&'a str, u8)>> {
    let first = rows.first()?;
    if let Value::Map(fields) = first {
        let schema: Vec<(&'a str, u8)> = fields.iter()
            .map(|(k, v)| (*k, value_to_symbol(v)))
            .collect();
        Some(schema)
    } else {
        None
    }
}

/// Serializes an array of Maps as a @Table.
fn stringify_table_block(out: &mut String, name: &str, rows: &[Value<'_>], schema: &[(&str, u8)]) {
    let col_defs: Vec<String> = schema.iter()
        .map(|(col, sym)| format!("{}{}", *sym as char, col))
        .collect();
    out.push_str(&format!("@Table[{}] {}\n", name, col_defs.join(" | ")));

    for row in rows {
        if let Value::Map(fields) = row {
            let cells: Vec<String> = fields.iter()
                .map(|(_, v)| match v {
                    Value::Null => "~".to_string(),
                    Value::Bool(true) => "1".to_string(),
                    Value::Bool(false) => "0".to_string(),
                    Value::Int(i) => i.to_string(),
                    Value::Float(f) => format_float(*f),
                    Value::Str(s)      => escape_str(s),
                    Value::StrOwned(s) => escape_str(s),
                    Value::DateTime(s) => s.to_string(),
                    _ => "~".to_string(),
                })
                .collect();
            out.push_str(&cells.join(" | "));
            out.push('\n');
        }
    }
}

fn value_to_symbol(v: &Value<'_>) -> u8 {
    match v {
        Value::Bool(_)           => b'?',
        Value::Int(_)            => b'#',
        Value::Float(_)          => b'#',
        Value::DateTime(_)       => b'*',
        _                        => b'$',
    }
}

fn format_float(f: f64) -> String {
    if f.fract() == 0.0 && f.abs() < 1e15 {
        format!("{:.1}", f)
    } else {
        format!("{}", f)
    }
}

fn escape_str(s: &str) -> String {
    if s.contains('|') || s.contains('\\') || s.contains('\n') {
        s.replace('\\', "\\\\")
         .replace('|', "\\|")
         .replace('\n', "\\n")
    } else {
        s.to_string()
    }
}

/// A `$` list item: escapes `\` `,` `[` `]` `|` and line breaks.
fn escape_item(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' | ',' | '[' | ']' | '|' => { out.push('\\'); out.push(ch); }
            '\n' => out.push_str("\\n"),
            _ => out.push(ch),
        }
    }
    out
}

pub use stringify_document as stringify;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::value::{Document, DocumentMetadata, Value};

    #[test]
    fn test_stringify_struct() {
        let doc = Document {
            metadata: DocumentMetadata::default(),
            data: vec![
                ("config", Value::Map(vec![
                    ("host", Value::Str("localhost")),
                    ("port", Value::Int(8080)),
                    ("debug", Value::Bool(true)),
                ])),
            ],
            models: vec![],
        };
        let out = stringify_document(&doc);
        assert!(out.contains("@Struct[config]"));
        assert!(out.contains("$host = localhost"));
        assert!(out.contains("#port = 8080"));
        assert!(out.contains("?debug = 1"));
    }

    #[test]
    fn test_escape_pipe() {
        assert_eq!(escape_str("a|b"), "a\\|b");
        assert_eq!(escape_str("normal"), "normal");
    }
}
