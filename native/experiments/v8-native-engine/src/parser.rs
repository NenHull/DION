//! A minimal DION parser: proof of concept.
//!
//! The structural difference from `native/crates/dion-core/src/parser.rs`: there
//! is no intermediate `Value<'a>` (a Rust enum). The parser writes straight into
//! a `v8::Object` as it consumes the text, in a single pass, with no separate
//! conversion/serialization step.
//!
//! Scope of this first version (small on purpose): a single `@Struct[name]`
//! block with `$` (string), `#` (number) and `?` (boolean) fields. It does not
//! cover `@Table`/`@Blob`/nesting/DateTime/Map/Set yet: the goal is to prove the
//! architecture (parse -> v8::Object directly), not to reimplement the whole
//! grammar at once. See `spec/dion-text-format.md` at the project root for the
//! full grammar this parser should reach.

pub struct ParseError(pub String);

/// Parses a single `@Struct[name]` block and returns a `v8::Local<v8::Object>`
/// built directly, with no intermediate AST.
pub fn parse_struct_into_v8<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    input: &str,
) -> Result<v8::Local<'s, v8::Object>, ParseError> {
    let mut lines = input.lines();

    let header = lines
        .next()
        .ok_or_else(|| ParseError("empty document".to_string()))?
        .trim();

    if !header.starts_with("@Struct[") {
        return Err(ParseError(format!(
            "expected '@Struct[name]', got: \"{}\"",
            header
        )));
    }

    let obj = v8::Object::new(scope);

    for raw_line in lines {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with("//") {
            continue;
        }

        let symbol = line
            .chars()
            .next()
            .ok_or_else(|| ParseError("unexpected empty line".to_string()))?;
        let rest = &line[symbol.len_utf8()..];

        let eq_pos = rest.find('=').ok_or_else(|| {
            ParseError(format!("expected '=' in the line: \"{}\"", line))
        })?;
        let key = rest[..eq_pos].trim();
        let raw_val = rest[eq_pos + 1..].trim();

        let key_v8 = v8::String::new(scope, key)
            .ok_or_else(|| ParseError("invalid key (UTF-8?)".to_string()))?;

        match symbol {
            '$' => {
                let val = v8::String::new(scope, raw_val)
                    .ok_or_else(|| ParseError("invalid string (UTF-8?)".to_string()))?;
                obj.set(scope, key_v8.into(), val.into());
            }
            '#' => {
                if raw_val.starts_with('+') {
                    return Err(ParseError(format!(
                        "explicit plus sign not allowed: \"{}\"",
                        raw_val
                    )));
                }
                let num: f64 = raw_val
                    .parse()
                    .map_err(|_| ParseError(format!("invalid number: \"{}\"", raw_val)))?;
                if !num.is_finite() {
                    return Err(ParseError("NaN/Infinity are not allowed in DION".to_string()));
                }
                let val = v8::Number::new(scope, num);
                obj.set(scope, key_v8.into(), val.into());
            }
            '?' => {
                let val = match raw_val {
                    "1" => v8::Boolean::new(scope, true),
                    "0" => v8::Boolean::new(scope, false),
                    other => {
                        return Err(ParseError(format!(
                            "invalid boolean: \"{}\". Use 1 or 0",
                            other
                        )))
                    }
                };
                obj.set(scope, key_v8.into(), val.into());
            }
            other => {
                return Err(ParseError(format!(
                    "type symbol not supported in this proof of concept: '{}'",
                    other
                )))
            }
        };
    }

    Ok(obj)
}
