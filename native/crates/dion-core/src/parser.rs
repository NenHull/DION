//! DION parser: generic document parse (Config + Table)
//!
//! Uses the zero-copy Scanner to walk the input in a single pass.
//! Dispatches by profile: @Table → parse_table_columnar, @Struct → parse_struct.
//!
//! Meant as a future replacement for src/parser/parser.js on the generic profile.

use crate::error::ParseError;
use crate::scanner::Scanner;
use crate::value::{Document, DocumentMetadata, EncryptMetadata, Model, ModelField, NonceMetadata, SignMetadata, Value};

/// Result of a generic document parse.
pub type ParseResult<'a> = Result<Document<'a>, ParseError>;

/// Checks whether the key is forbidden (prototype pollution protection).
pub(crate) fn check_forbidden_key(key: &str) -> Result<(), ParseError> {
    if key == "__proto__" || key == "constructor" || key == "prototype" {
        return Err(ParseError::new("PROTOTYPE_POLLUTION", format!("Forbidden key: \"{}\"", key)));
    }
    Ok(())
}

/// Error that sends the document to the reference JavaScript parser: Rust
/// does not read it exactly the same. DION's public API redoes the parse in JS.
fn defer(msg: &str) -> ParseError {
    ParseError::new("DEFER_TO_REFERENCE", msg)
}

/// The document has something the JS parser handles with rules this parser does
/// not reproduce: BOM, `\r` outside `\r\n`, TAB and other control characters, or
/// Unicode spaces (JS `trim()` removes U+00A0, U+2028, U+FEFF...; Rust only
/// removes ' '). In those cases Rust defers instead of risking a different
/// result (parity checked by the `native` target of `npm run fuzz`).
pub(crate) fn needs_reference(input: &str) -> bool {
    let b = input.as_bytes();
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if (0x20..0x80).contains(&c) || c == b'\n' { i += 1; continue; }
        if c == b'\r' {
            if b.get(i + 1) != Some(&b'\n') { return true; }
            i += 2;
            continue;
        }
        if c < 0x20 { return true; }
        // Non-ASCII: check the whole character.
        let ch = input[i..].chars().next().unwrap_or('\0');
        if ch.is_whitespace() || ch == '\u{feff}' { return true; }
        i += ch.len_utf8();
    }
    false
}

/// Parses a whole DION document in a single pass.
/// Returns a Document with metadata and data in insertion order.
pub fn parse_document(input: &str) -> ParseResult<'_> {
    if needs_reference(input) {
        return Err(defer("Space, control character or BOM with its own rule in JS: handled by the reference parser"));
    }
    let src = input.as_bytes();
    let mut scanner = Scanner::new(src);
    let mut doc = Document {
        metadata: DocumentMetadata::default(),
        data: Vec::new(),
        models: Vec::new(),
    };

    while !scanner.is_eof() {
        let indent = scanner.peek_indent();
        // Skip the indentation
        for _ in 0..indent { scanner.advance(); }

        match scanner.peek() {
            None => break,
            Some(b'\n') | Some(b'\r') => { scanner.advance(); }
            Some(b'/') if scanner.peek_at(1) == Some(b'/') => {
                // Comment: skip the line
                scanner.read_line();
            }
            Some(b'@') => {
                let (line, column, offset) = scanner.snapshot();
                scanner.advance(); // consume '@'
                let rest_bytes = scanner.read_line();
                let rest = std::str::from_utf8(rest_bytes)
                    .map_err(|_| ParseError::new("INVALID_UTF8", "Directive with invalid UTF-8"))?;

                // An error without a position (forbidden block or column name, unknown
                // directive): point at the directive's line, as JS does.
                parse_directive(rest, &mut scanner, &mut doc, input).map_err(|err| {
                    if err.line == 0 { err.with_location(line, column, offset) } else { err }
                })?;
            }
            _ => {
                // Content outside a block (`--` included): JS gives the error
                // (CONTENT_OUTSIDE_BLOCK, CLOSE_WITHOUT_BLOCK...). Rust used to skip
                // the line and accept the document.
                return Err(defer("Content outside a block: handled by the reference parser"));
            }
        }
    }

    Ok(doc)
}

/// Validates a DION document without building the tree: Ok(()) if it is valid.
pub fn validate_document(input: &str) -> Result<(), ParseError> {
    parse_document(input).map(|_| ())
}

// ── Directive dispatch ────────────────────────────────────────────────────────

fn parse_directive<'a>(
    rest: &'a str,
    scanner: &mut Scanner<'a>,
    doc: &mut Document<'a>,
    _input: &'a str,
) -> Result<(), ParseError> {
    if rest.starts_with("Struct[") {
        let (name, _schema) = extract_bracket_name(rest, "Struct[")?;
        check_forbidden_key(name)?;
        // `- ` items right below the directive: the block is a list of objects.
        if next_item_indent(scanner, _input.as_bytes()).is_some() {
            let list = parse_list_items(scanner, _input, None, 1)?;
            doc.data.push((name, list));
        } else {
            let obj = parse_struct_block(scanner, _input, None, 0)?;
            doc.data.push((name, Value::Map(obj)));
        }
    } else if rest.starts_with("Table[") {
        let (name, schema_str) = extract_bracket_name(rest, "Table[")?;
        check_forbidden_key(name)?;
        let table_val = parse_table_block(scanner, name, schema_str)?;
        doc.data.push((name, table_val));
    } else if rest.starts_with("Blob[") {
        let (name, _) = extract_bracket_name(rest, "Blob[")?;
        check_forbidden_key(name)?;
        let blob = parse_blob_block(scanner)?;
        doc.data.push((name, Value::Blob(blob)));
    } else if rest.starts_with("Model[") {
        let (name, _) = extract_bracket_name(rest, "Model[")?;
        let fields = parse_model_block(scanner)?;
        doc.models.push(Model { name, fields });
    } else if rest.starts_with("Route[") {
        let route_obj = parse_struct_block(scanner, _input, None, 0)?;
        merge_route(doc, route_obj);
    } else if rest.starts_with("Nonce[") {
        let (time, id) = nonce_directive(rest)?;
        doc.metadata.nonce = Some(NonceMetadata { time, id });
    } else if rest.starts_with("Schema[") {
        let (name, fingerprint) = schema_directive(rest)?;
        match doc.metadata.schema.iter_mut().find(|(n, _)| *n == name) {
            Some(entry) => entry.1 = fingerprint,
            None => doc.metadata.schema.push((name, fingerprint)),
        }
    } else if let Some((method, endpoint)) = http_shortcut(rest)? {
        // `@POST /path`: short form of @Route (decision 3.3).
        merge_route(doc, vec![("method", Value::Str(method)), ("endpoint", Value::Str(endpoint))]);
    } else if rest.starts_with("Sign[") {
        let bracket_end = rest.find(']').ok_or_else(|| defer("@Sign without ]: handled by the reference parser"))?;
        let algo = &rest[5..bracket_end];
        let hash = rest[bracket_end + 1..].trim();
        doc.metadata.sign = Some(SignMetadata { algo, hash });
    } else if rest.starts_with("Encrypt[") {
        let bracket_end = rest.find(']').ok_or_else(|| defer("@Encrypt without ]: handled by the reference parser"))?;
        let algo = &rest[8..bracket_end];
        doc.metadata.encrypt = Some(EncryptMetadata { algo });
    } else if rest.starts_with("Stream[") {
        // @Stream has no representation in the Rust Document.
        return Err(ParseError::new("DEFER_TO_REFERENCE",
            "@Stream: handled by the reference parser"));
    } else if rest.len() < 3 {
        return Err(ParseError::new("UNEXPECTED_DIRECTIVE", format!("Malformed directive: @{}", rest)));
    } else {
        // Same as the JS lexer: an unknown directive is an error (it used to be
        // ignored here and refused in JS, so the two parsers disagreed).
        let name = rest.split('[').next().unwrap_or(rest);
        return Err(ParseError::new("UNEXPECTED_DIRECTIVE", format!("Unknown directive: @{}", name))
            .with_hint("Valid directives: @Struct, @Table, @Blob, @Stream, @Model, @Route, @Sign, @Nonce, @Schema, @Encrypt and @GET/@POST/@PUT/@PATCH/@DELETE/@HEAD/@OPTIONS /path"));
    }
    Ok(())
}

// ── @Nonce and @Schema ────────────────────────────────────────────────────────
// Same rules as src/core/transport-rules.js.

/// Splits `Name[inside] rest` into (inside, rest), both trimmed.
fn bracket_and_rest<'a>(rest: &'a str, prefix: &str) -> Option<(&'a str, &'a str)> {
    let end = rest.find(']')?;
    Some((rest[prefix.len()..end].trim(), rest[end + 1..].trim()))
}

fn all_digits(s: &[u8]) -> bool {
    s.iter().all(|b| b.is_ascii_digit())
}

/// `YYYY-MM-DDTHH:MM:SS[.f{1,9}](Z|±HH:MM)`: only the shape, like the JS regex.
fn is_nonce_time(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() < 20 {
        return false;
    }
    let fixed = all_digits(&b[0..4]) && b[4] == b'-' && all_digits(&b[5..7]) && b[7] == b'-'
        && all_digits(&b[8..10]) && b[10] == b'T' && all_digits(&b[11..13]) && b[13] == b':'
        && all_digits(&b[14..16]) && b[16] == b':' && all_digits(&b[17..19]);
    if !fixed {
        return false;
    }
    let mut i = 19;
    if b[i] == b'.' {
        let start = i + 1;
        i = start;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        let n = i - start;
        if n == 0 || n > 9 {
            return false;
        }
    }
    let tz = &b[i..];
    tz == b"Z"
        || (tz.len() == 6 && (tz[0] == b'+' || tz[0] == b'-') && all_digits(&tz[1..3]) && tz[3] == b':' && all_digits(&tz[4..6]))
}

fn is_nonce_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

fn is_schema_name(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 128
        && (b[0].is_ascii_alphabetic() || b[0] == b'_')
        && b[1..].iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'-'))
        && !matches!(s, "__proto__" | "constructor" | "prototype")
}

fn is_fingerprint(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn nonce_directive(rest: &str) -> Result<(&str, &str), ParseError> {
    let (time, id) = bracket_and_rest(rest, "Nonce[").unwrap_or(("", ""));
    if !is_nonce_time(time) {
        return Err(ParseError::new("INVALID_NONCE", format!("@Nonce with an invalid instant: \"{}\"", time)));
    }
    if !is_nonce_id(id) {
        return Err(ParseError::new("INVALID_NONCE", format!("@Nonce with an invalid id: \"{}\"", id)));
    }
    Ok((time, id))
}

fn schema_directive(rest: &str) -> Result<(&str, &str), ParseError> {
    let (name, fingerprint) = bracket_and_rest(rest, "Schema[").unwrap_or(("", ""));
    if !is_schema_name(name) {
        return Err(ParseError::new("INVALID_SCHEMA_REF", format!("@Schema with an invalid model name: \"{}\"", name)));
    }
    if !is_fingerprint(fingerprint) {
        return Err(ParseError::new("INVALID_SCHEMA_REF", format!("@Schema with an invalid fingerprint: \"{}\"", fingerprint)));
    }
    Ok((name, fingerprint))
}

/// `@POST /x` and `@Route[api]` add up in metadata.route; what comes later
/// wins per key and keeps its position (like Object.assign in JS).
fn merge_route<'a>(doc: &mut Document<'a>, fields: Vec<(&'a str, Value<'a>)>) {
    let route = doc.metadata.route.get_or_insert_with(Vec::new);
    for (k, v) in fields {
        match route.iter_mut().find(|(rk, _)| *rk == k) {
            Some(slot) => slot.1 = v,
            None => route.push((k, v)),
        }
    }
}

const HTTP_METHODS: [&str; 7] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/// `GET /path` → (method, path); `Ok(None)` if it is not an HTTP method.
fn http_shortcut(rest: &str) -> Result<Option<(&str, &str)>, ParseError> {
    let word_end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let word = &rest[..word_end];
    if !HTTP_METHODS.contains(&word) { return Ok(None); }
    let endpoint = rest[word_end..].trim();
    if endpoint.is_empty() {
        return Err(ParseError::new("UNEXPECTED_DIRECTIVE", format!("@{} requires a path", word)));
    }
    Ok(Some((word, endpoint)))
}

fn extract_bracket_name<'a>(s: &'a str, prefix: &str) -> Result<(&'a str, &'a str), ParseError> {
    // No `]`: JS has its own rules (it sometimes accepts, as in `@Struct[s`).
    let bracket_end = s.find(']').ok_or_else(|| defer("Directive without ]: handled by the reference parser"))?;
    let name = &s[prefix.len()..bracket_end];
    let rest = s[bracket_end + 1..].trim();
    Ok((name, rest))
}

// ── @Struct ───────────────────────────────────────────────────────────────────

/// Maximum nesting depth for `@Struct`/`@Route` (matches JS `DEFAULT_LIMITS.maxDepth`).
const MAX_DEPTH: usize = 64;

fn parse_struct_block<'a>(
    scanner: &mut Scanner<'a>,
    input: &'a str,
    parent_indent: Option<usize>,
    depth: usize,
) -> Result<Vec<(&'a str, Value<'a>)>, ParseError> {
    struct_block(scanner, input, parent_indent, None, true, depth)
}

/// A `- ...` line, or a lone `-`, from `p`: an item of a list of objects.
fn is_list_item(src: &[u8], p: usize) -> bool {
    src.get(p) == Some(&b'-') && matches!(src.get(p + 1), None | Some(b' ' | b'\n' | b'\r'))
}

/// Indentation of the next line with content (skipping blank lines and comments), if
/// it is a `- ` item. Consumes nothing.
fn next_item_indent(scanner: &Scanner<'_>, src: &[u8]) -> Option<usize> {
    let mut pos = scanner.pos;
    loop {
        let mut p = pos;
        while src.get(p) == Some(&b' ') { p += 1; }
        match src.get(p) {
            None => return None,
            Some(b'\n') => { pos = p + 1; }
            Some(b'\r') if src.get(p + 1) == Some(&b'\n') => { pos = p + 2; }
            Some(b'/') if src.get(p + 1) == Some(&b'/') => {
                pos = memchr::memchr(b'\n', &src[p..]).map_or(src.len(), |o| p + o + 1);
            }
            _ => return if is_list_item(src, p) { Some(p - pos) } else { None },
        }
    }
}

/// `- ...` items of a list of objects (decision 3.6, `_openListItem` in
/// JS): lines indented deeper than `parent` (the `+name:`; None at the top of a
/// @Struct). Each item is an object; the text after `- ` is its first line,
/// at the column where it starts. Forms that JS refuses are errors here too (and
/// JS redoes the parse to give the canonical error).
fn parse_list_items<'a>(
    scanner: &mut Scanner<'a>,
    input: &'a str,
    parent: Option<usize>,
    depth: usize,
) -> Result<Value<'a>, ParseError> {
    let src = input.as_bytes();
    let max_items = crate::typed_table::TypedLimits::default().max_table_rows;
    let mut items = Vec::new();
    loop {
        if scanner.is_eof() { break; }
        let (line, column, offset) = scanner.snapshot();
        let ind = scanner.peek_indent();
        let p = scanner.pos + ind;
        match src.get(p) {
            None | Some(b'\n') | Some(b'\r') => { scanner.read_line(); continue; }
            Some(b'/') if src.get(p + 1) == Some(&b'/') => { scanner.read_line(); continue; }
            Some(b'@') => break,
            _ => {}
        }
        if parent.is_some_and(|par| ind <= par) { break; }
        let at = |err: ParseError| err.with_location(line, column, offset);
        if !is_list_item(src, p) {
            return Err(at(ParseError::new("INVALID_LIST_ITEM", "Field inside a list, outside an item")));
        }
        if items.len() >= max_items {
            return Err(at(ParseError::new("LIMIT_TABLE_ROWS", format!("List exceeds {} items", max_items))));
        }
        if depth >= MAX_DEPTH {
            return Err(at(ParseError::new("LIMIT_DEPTH", format!("Document exceeds {} levels of nesting", MAX_DEPTH))));
        }
        while scanner.pos <= p { scanner.advance(); } // indentation and '-'
        let mut col = ind + 1;
        while scanner.peek() == Some(b' ') { scanner.advance(); col += 1; }
        let fields = match scanner.peek() {
            None | Some(b'\n') | Some(b'\r') => {
                scanner.read_line();
                struct_block(scanner, input, Some(ind), None, false, depth + 1)?
            }
            Some(c) => {
                // Same as JS: after "- " comes a field (with a symbol, `+`,
                // or `name=value`) or another "- " (an error further on).
                let start = scanner.pos;
                let end = memchr::memchr(b'\n', &src[start..]).map_or(src.len(), |o| start + o);
                let text = Scanner::as_str(&src[start..end])?;
                let untyped = text.find('=').is_some_and(|eq| {
                    let key = text[..eq].trim();
                    eq > 0 && key.chars().next().is_some_and(|k| k.is_ascii_alphanumeric() || k == '_' || !k.is_ascii())
                });
                let starts_close = c == b'-' && src.get(start + 1) == Some(&b'-');
                if !(is_type_symbol(c) || c == b'+' || is_list_item(src, start) || (untyped && !starts_close)) {
                    return Err(at(ParseError::new("INVALID_LIST_ITEM",
                        format!("Invalid content after \"- \": \"{}\"", text.trim()))));
                }
                struct_block(scanner, input, Some(ind), Some(col), false, depth + 1)?
            }
        };
        items.push(Value::Map(fields));
    }
    Ok(Value::Array(items))
}

/// Body of an object: lines indented deeper than `parent_indent`.
/// `first_indent`: the first line starts in the middle of the current line (the content of a
/// `- ` item), at that column. `check_ambiguous`: `+obj:` with no fields followed by a
/// field in the same column is an error (not for items, where JS gives another error).
fn struct_block<'a>(
    scanner: &mut Scanner<'a>,
    input: &'a str,
    parent_indent: Option<usize>,
    mut first_indent: Option<usize>,
    check_ambiguous: bool,
    depth: usize,
) -> Result<Vec<(&'a str, Value<'a>)>, ParseError> {
    let mut obj: Vec<(&'a str, Value<'a>)> = Vec::new();
    let src = input.as_bytes();

    loop {
        if scanner.is_eof() { break; }

        let (line, column, offset) = scanner.snapshot();
        let (indent, peek_pos) = match first_indent.take() {
            Some(col) => (col, scanner.pos),
            None => {
                let ind = scanner.peek_indent();
                (ind, scanner.pos + ind)
            }
        };

        if peek_pos >= src.len() {
            scanner.read_line();
            continue;
        }

        let ch = src[peek_pos];

        // Next block directive: end of the struct
        if ch == b'@' { break; }

        // Comments never close an object (JS skips them before looking at the
        // indentation), whatever their column.
        if ch == b'/' && src.get(peek_pos + 1) == Some(&b'/') {
            scanner.read_line();
            continue;
        }

        // `--` closes the innermost open object, whatever its column, as in JS
        // (it pops one level). Consuming it here keeps the enclosing block from
        // seeing the same line and closing a second level.
        if ch == b'-' && src.get(peek_pos + 1) == Some(&b'-') {
            scanner.read_line();
            // At the top of the block no object is open: JS ignores the `--`.
            if parent_indent.is_none() { continue; }
            break;
        }

        // A nested block only takes lines deeper than the line that opened
        // it. Lines at the same level belong to the parent object.
        if let Some(parent) = parent_indent {
            if ch != b'\n' && ch != b'\r' && indent <= parent {
                // `+obj:` with no fields followed by a field in the SAME column: ambiguous
                // (decision 3.1), same as `_checkAmbiguousIndent` in JS.
                // (Comments and `--` were handled above.)
                if check_ambiguous && obj.is_empty() && indent == parent && ch != b'>' {
                    return Err(ParseError::new("AMBIGUOUS_INDENT",
                        "An object with no fields is followed by a field in the same column")
                        .with_location(line, column, offset)
                        .with_hint("Indent the fields of the object or, for an empty object, write \"--\" on the next line"));
                }
                break;
            }
        }

        // Skip the indentation
        while scanner.pos < peek_pos { scanner.advance(); }

        match scanner.peek() {
            None | Some(b'\n') | Some(b'\r') => { scanner.advance(); }
            Some(b'+') => {
                // Sub-object: +name:
                scanner.advance(); // consume '+'
                let line_bytes = scanner.read_line();
                let text = Scanner::as_str(line_bytes)?;
                let at = |err: ParseError| err.with_location(line, column, offset);
                // `+items[] #qty | $product`: a list of records (decision 3.2).
                if let Some((name, schema)) = list_header(text) {
                    check_forbidden_key(name).map_err(at)?;
                    let rows = parse_list_rows(scanner, src, indent, name, schema).map_err(|err| {
                        if err.line == 0 { at(err) } else { err }
                    })?;
                    obj.push((name, rows));
                    continue;
                }
                let colon_pos = text.find(':').unwrap_or(text.len());
                let name = text[..colon_pos].trim();
                check_forbidden_key(name).map_err(at)?;
                if depth >= MAX_DEPTH {
                    return Err(at(ParseError::new("LIMIT_DEPTH", format!("Document exceeds {} levels of nesting", MAX_DEPTH))));
                }
                // `+name:` followed by deeper `- ` items: a list of
                // objects (decision 3.6).
                if next_item_indent(scanner, src).is_some_and(|ii| ii > indent) {
                    let list = parse_list_items(scanner, input, Some(indent), depth + 1)?;
                    obj.push((name, list));
                    continue;
                }
                let nested = parse_struct_block(scanner, input, Some(indent), depth + 1)?;
                obj.push((name, Value::Map(nested)));
            }
            Some(sym) if is_type_symbol(sym) => {
                scanner.advance(); // consume the symbol
                let line_bytes = scanner.read_line();
                let raw_line = Scanner::as_str(line_bytes)?;
                let eq_pos = raw_line.find('=').ok_or_else(|| {
                    ParseError::new("MISSING_EQUALS", format!("Expected '=' after '{}{}'", sym as char, raw_line))
                })?;
                let key = raw_line[..eq_pos].trim();
                check_forbidden_key(key).map_err(|err| err.with_location(line, column, offset))?;
                let raw_val = raw_line[eq_pos + 1..].trim();
                let val = cast_assignment(sym, raw_val)
                    .map_err(|err| err.with_location(line, column, offset))?;
                obj.push((key, val));
            }
            Some(ch) => {
                // `field=value` with no symbol (llm profile): type inferred from the
                // value, like `inferUntyped` in JS. `>` is a blob line in the
                // JS lexer, not a field.
                // A `- ` item outside a list (lists are opened by `+name:`).
                if is_list_item(src, scanner.pos) {
                    return Err(ParseError::new("INVALID_LIST_ITEM", "Item \"- \" outside a list")
                        .with_location(line, column, offset));
                }
                if ch != b'>' {
                    let start = scanner.pos;
                    let mut end = memchr::memchr(b'\n', &src[start..]).map_or(src.len(), |o| start + o);
                    if end > start && src[end - 1] == b'\r' { end -= 1; }
                    let text = Scanner::as_str(&src[start..end])?;
                    if let Some(eq) = text.find('=') {
                        let key = text[..eq].trim();
                        // A key starts with a letter, digit, `_` or non-ASCII
                        // (same as JS): `^x = 1` is still an unknown symbol.
                        let starts_ok = key.chars().next()
                            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || !c.is_ascii());
                        if eq > 0 && starts_ok {
                            scanner.read_line();
                            let at = |err: ParseError| err.with_location(line, column, offset);
                            check_forbidden_key(key).map_err(at)?;
                            let val = cast_untyped(text[eq + 1..].trim()).map_err(at)?;
                            obj.push((key, val));
                            continue;
                        }
                    }
                }
                return Err(ParseError::new("UNKNOWN_SYMBOL", format!("Unknown symbol: \"{}\" — inside @Struct, use $ # ? * % &", ch as char))
                    .with_location(scanner.line, scanner.column, scanner.pos));
            }
        }
    }

    Ok(obj)
}

/// A header with a `+name(...)` column (nested schema, decision 3.7), same as
/// `isNestedSchema` in JS: with none, the old reading applies.
fn is_nested_schema(schema_str: &str) -> bool {
    schema_str.contains('+') && schema_str.split('|').any(|def| def.trim().starts_with('+'))
}

/// A form JS refuses (or that can't be reproduced here for sure): the public
/// API redoes the parse in JS, which gives the result or the canonical error.
fn defer_nested() -> ParseError {
    ParseError::new("DEFER_TO_REFERENCE", "Nested header: handled by the reference parser")
}

enum NestedCol<'a> {
    Value(&'a str, u8),
    Object(&'a str, Vec<NestedCol<'a>>),
    List(&'a str, Box<NestedLevel<'a>>),
}

/// One level of the nested header: columns in order, cells per line and the
/// position of the list column (if any).
struct NestedLevel<'a> {
    cols: Vec<NestedCol<'a>>,
    cells: usize,
    list: Option<usize>,
}

fn nested_skip(b: &[u8], i: &mut usize) {
    while *i < b.len() && b[*i] == b' ' { *i += 1; }
}

/// A column name up to `| ( ) [ ]`, trimmed. Accepted only when JS
/// `trim()` would give the same name (no other Unicode spaces at the ends).
fn nested_name<'a>(s: &'a str, i: &mut usize) -> Result<&'a str, ParseError> {
    let b = s.as_bytes();
    let start = *i;
    while *i < b.len() && !matches!(b[*i], b'|' | b'(' | b')' | b'[' | b']') { *i += 1; }
    let name = s[start..*i].trim_matches(' ');
    let edge_ws = |c: Option<char>| c.is_some_and(|c| c.is_whitespace() || c == '\u{feff}');
    if name.is_empty() || edge_ws(name.chars().next()) || edge_ws(name.chars().last()) {
        return Err(defer_nested());
    }
    check_forbidden_key(name)?;
    Ok(name)
}

fn nested_col_name<'a>(col: &NestedCol<'a>) -> &'a str {
    match col { NestedCol::Value(n, _) | NestedCol::Object(n, _) | NestedCol::List(n, _) => n }
}

/// `parseNestedSchema` in JS. `closing`: the level is inside parentheses.
fn nested_level<'a>(s: &'a str, i: &mut usize, depth: usize, closing: bool) -> Result<NestedLevel<'a>, ParseError> {
    if depth > 64 { return Err(defer_nested()); }
    let b = s.as_bytes();
    let mut cols: Vec<NestedCol<'a>> = Vec::new();
    let mut cells = 0usize;
    let mut list = None;
    loop {
        nested_skip(b, i);
        match b.get(*i).copied() {
            Some(b'+') => {
                *i += 1;
                let name = nested_name(s, i)?;
                nested_skip(b, i);
                let mut is_list = false;
                if b.get(*i) == Some(&b'[') {
                    if b.get(*i + 1) != Some(&b']') { return Err(defer_nested()); }
                    *i += 2;
                    is_list = true;
                    nested_skip(b, i);
                }
                if b.get(*i) != Some(&b'(') { return Err(defer_nested()); }
                *i += 1;
                let inner = nested_level(s, i, depth + 1, true)?;
                *i += 1; // ')'
                if is_list {
                    if list.is_some() || inner.cells == 0 { return Err(defer_nested()); }
                    list = Some(cols.len());
                    cols.push(NestedCol::List(name, Box::new(inner)));
                } else {
                    if inner.list.is_some() || inner.cols.is_empty() { return Err(defer_nested()); }
                    cells += inner.cells;
                    cols.push(NestedCol::Object(name, inner.cols));
                }
            }
            Some(sym @ (b'$' | b'#' | b'?' | b'*' | b'%' | b'&')) => {
                *i += 1;
                let name = nested_name(s, i)?;
                cols.push(NestedCol::Value(name, sym));
                cells += 1;
            }
            _ => return Err(defer_nested()),
        }
        nested_skip(b, i);
        if b.get(*i) == Some(&b'|') { *i += 1; continue; }
        let done = if closing { b.get(*i) == Some(&b')') } else { *i >= b.len() };
        if !done { return Err(defer_nested()); }
        // A repeated name in the same object: JS keeps the last value at the
        // first one's position; here only the case without repeats.
        for (n, col) in cols.iter().enumerate() {
            let name = nested_col_name(col);
            if cols[..n].iter().any(|c| nested_col_name(c) == name) { return Err(defer_nested()); }
        }
        return Ok(NestedLevel { cols, cells, list });
    }
}

fn parse_nested_schema(schema_str: &str) -> Result<NestedLevel<'_>, ParseError> {
    let mut i = 0;
    let root = nested_level(schema_str, &mut i, 0, false)?;
    if root.cells == 0 { return Err(defer_nested()); }
    Ok(root)
}

/// A record's object: cells from `k`, in header order. The
/// list goes in as null at its position and is swapped for the items later.
fn nested_record<'a>(cols: &[NestedCol<'a>], cells: &[&'a [u8]], k: &mut usize) -> Result<Vec<(&'a str, Value<'a>)>, ParseError> {
    let mut obj = Vec::with_capacity(cols.len());
    for col in cols {
        match col {
            NestedCol::Value(name, sym) => {
                let cell = Scanner::as_str(cells[*k])?;
                *k += 1;
                let v = if cell == "~" || cell.is_empty() { Value::Null } else { cast_value(*sym, cell)? };
                obj.push((*name, v));
            }
            NestedCol::Object(name, sub) => obj.push((*name, Value::Map(nested_record(sub, cells, k)?))),
            NestedCol::List(name, _) => obj.push((*name, Value::Null)),
        }
    }
    Ok(obj)
}

/// Lines of one level (`_readNestedRows` in JS): one per record, all in the
/// same column and deeper than `parent`; the list items right below
/// each record, deeper than it.
fn nested_rows<'a>(
    scanner: &mut Scanner<'a>,
    level: &NestedLevel<'a>,
    parent: Option<usize>,
) -> Result<Vec<Value<'a>>, ParseError> {
    let src = scanner.src;
    let max_rows = crate::typed_table::TypedLimits::default().max_table_rows;
    let mut rows = Vec::new();
    let mut row_indent: Option<usize> = None;
    loop {
        if scanner.is_eof() { break; }
        let ind = scanner.peek_indent();
        let p = scanner.pos + ind;
        let c = src.get(p).copied();
        match c {
            None | Some(b'\n') | Some(b'\r') => { scanner.read_line(); continue; }
            Some(b'/') if src.get(p + 1) == Some(&b'/') => { scanner.read_line(); continue; }
            _ => {}
        }
        if parent.is_some_and(|par| ind <= par) || c == Some(b'@') { break; }
        match row_indent {
            None => row_indent = Some(ind),
            Some(r) if r != ind => return Err(defer_nested()),
            _ => {}
        }
        if matches!(c, Some(b'$' | b'#' | b'?' | b'*' | b'%' | b'&' | b'+' | b'>' | b'\t'))
            || (c == Some(b'-') && src.get(p + 1) == Some(&b'-'))
            || rows.len() >= max_rows
        {
            return Err(defer_nested());
        }
        let (l, col, off) = scanner.snapshot();
        let line = Scanner::as_str(scanner.read_line())?;
        let cells: Vec<&'a [u8]> = Scanner::split_pipe(line.as_bytes()).collect();
        if cells.len() < level.cells { return Err(defer_nested()); }
        let mut k = 0;
        let mut row = nested_record(&level.cols, &cells, &mut k).map_err(|e| e.with_location(l, col, off))?;
        if let Some(li) = level.list {
            if let NestedCol::List(_, sub) = &level.cols[li] {
                row[li].1 = Value::Array(nested_rows(scanner, sub, Some(ind))?);
            }
        }
        rows.push(Value::Map(row));
    }
    Ok(rows)
}

/// `name[] schema` (the text after `+`) → (name, schema), like LIST_HEADER
/// in the JS lexer: a non-empty name without `:` `[` `]`.
fn list_header(text: &str) -> Option<(&str, &str)> {
    let pos = text.find("[]")?;
    let name = text[..pos].trim();
    if name.is_empty() || name.contains([':', '[', ']']) { return None; }
    Some((name, text[pos + 2..].trim()))
}

/// Items of `+name[] #col | $col`: lines deeper than the header,
/// one per item, with the @Table cell rules (`_parseListRows` in JS).
/// Lines with a special form are left to the reference parser.
fn parse_list_rows<'a>(
    scanner: &mut Scanner<'a>,
    src: &'a [u8],
    header_indent: usize,
    name: &str,
    schema_str: &'a str,
) -> Result<Value<'a>, ParseError> {
    if is_nested_schema(schema_str) {
        let level = parse_nested_schema(schema_str)?;
        return Ok(Value::Array(nested_rows(scanner, &level, Some(header_indent))?));
    }
    let mut columns: Vec<(&'a str, u8)> = Vec::new();
    for def in schema_str.split('|') {
        let def = def.trim();
        if def.is_empty() { continue; }
        let col = &def[def.chars().next().map_or(0, char::len_utf8)..];
        // A `$tags[]` list column (decision 3.8): the JS parser reads it.
        if col.ends_with("[]") { return Err(defer_nested()); }
        check_forbidden_key(col)?;
        columns.push((col, def.as_bytes()[0]));
    }
    if columns.is_empty() {
        return Err(ParseError::new("INVALID_LIST_HEADER", format!("List \"+{}[]\" without columns", name)));
    }
    let mut rows = Vec::new();
    loop {
        if scanner.is_eof() { break; }
        let ind = scanner.peek_indent();
        let p = scanner.pos + ind;
        let c = src.get(p).copied();
        match c {
            None | Some(b'\n') | Some(b'\r') => { scanner.read_line(); continue; }
            Some(b'/') if src.get(p + 1) == Some(&b'/') => { scanner.read_line(); continue; }
            _ => {}
        }
        if ind <= header_indent || c == Some(b'@') { break; }
        if matches!(c, Some(b'$' | b'#' | b'?' | b'*' | b'%' | b'&' | b'+' | b'>' | b'\t'))
            || (c == Some(b'-') && src.get(p + 1) == Some(&b'-'))
        {
            return Err(ParseError::new("DEFER_TO_REFERENCE",
                "List line with a special form: handled by the reference parser"));
        }
        let (l, col, off) = scanner.snapshot();
        let at = |err: ParseError| err.with_location(l, col, off);
        let line = Scanner::as_str(scanner.read_line())?;
        let cells: Vec<&[u8]> = Scanner::split_pipe(line.as_bytes()).collect();
        if cells.len() < columns.len() {
            return Err(at(ParseError::new("TABLE_MISSING_COLUMN",
                format!("List item has {} columns; expected {}", cells.len(), columns.len()))));
        }
        let mut row = Vec::with_capacity(columns.len());
        for (i, &(col_name, sym)) in columns.iter().enumerate() {
            let cell = Scanner::as_str(cells[i])?;
            let val = if cell == "~" || cell.is_empty() { Value::Null } else { cast_value(sym, cell).map_err(at)? };
            row.push((col_name, val));
        }
        rows.push(Value::Map(row));
    }
    Ok(Value::Array(rows))
}

/// Value of a field with no symbol: `~` → null; `true`/`false` → boolean; a
/// finite number in JSON form → number; the rest follows `$` (text or array).
fn cast_untyped(raw: &str) -> Result<Value<'_>, ParseError> {
    match raw {
        "~" => return Ok(Value::Null),
        "true" => return Ok(Value::Bool(true)),
        "false" => return Ok(Value::Bool(false)),
        _ => {}
    }
    if is_json_number(raw) && raw.parse::<f64>().is_ok_and(f64::is_finite) {
        return cast_number(raw);
    }
    cast_assignment(b'$', raw)
}

/// `-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?`: the JSON number form.
fn is_json_number(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    let digits = |i: &mut usize| { let st = *i; while *i < b.len() && b[*i].is_ascii_digit() { *i += 1; } *i > st };
    if b.get(i) == Some(&b'-') { i += 1; }
    match b.get(i) {
        Some(b'0') => i += 1,
        Some(c) if c.is_ascii_digit() => { digits(&mut i); }
        _ => return false,
    }
    if b.get(i) == Some(&b'.') { i += 1; if !digits(&mut i) { return false; } }
    if matches!(b.get(i), Some(b'e') | Some(b'E')) {
        i += 1;
        if matches!(b.get(i), Some(b'+') | Some(b'-')) { i += 1; }
        if !digits(&mut i) { return false; }
    }
    i == b.len()
}

// ── @Table ────────────────────────────────────────────────────────────────────

fn parse_table_block<'a>(
    scanner: &mut Scanner<'a>,
    _name: &'a str,
    schema_str: &'a str,
) -> Result<Value<'a>, ParseError> {
    if is_nested_schema(schema_str) {
        let level = parse_nested_schema(schema_str)?;
        return Ok(Value::Array(nested_rows(scanner, &level, None)?));
    }
    // Parse the schema: "$col | #col | ..."
    // JS splits the header on every `|` (no escapes): with a `\` Rust defers.
    if schema_str.contains('\\') { return Err(defer("Header with \\: handled by the reference parser")); }
    let mut columns: Vec<(&'a str, u8)> = Vec::new();
    for cell in Scanner::split_pipe(schema_str.as_bytes()) {
        let cell_str = Scanner::as_str(cell)?;
        if cell_str.is_empty() { continue; }
        let sym = cell_str.as_bytes()[0];
        // A symbol that is not a type (`]`, a letter...): JS has its own rule.
        if !is_type_symbol(sym) { return Err(defer("Column without a type symbol: handled by the reference parser")); }
        // Same as JS (`colDef.substring(1)`): keeps the space after the symbol.
        let col_name = &cell_str[1..];
        // A `$tags[]` list column (decision 3.8): the JS parser reads it.
        if col_name.ends_with("[]") { return Err(defer_nested()); }
        check_forbidden_key(col_name)?;
        columns.push((col_name, sym));
    }
    // A table with no columns: JS reads the lines with its own rules.
    if columns.is_empty() { return Err(defer("@Table without columns: handled by the reference parser")); }

    let mut rows: Vec<Value<'a>> = Vec::new();

    loop {
        if scanner.is_eof() { break; }
        let peek_pos = scanner.pos + scanner.peek_indent();
        if peek_pos < scanner.src_len() && scanner.peek_byte_at(peek_pos) == b'@' { break; }

        let line_bytes = scanner.read_line();
        let line = Scanner::as_str(line_bytes)?;
        let first = line.bytes().find(|&b| b != b' ');
        let line = line.trim();
        if line.is_empty() || line.starts_with("//") { continue; }

        // Lines the JS lexer does not treat as table lines (assignment,
        // object, blob, close, tab in the indentation) have their own rules there
        // (skip, or MISSING_EQUALS/TAB_IN_INDENT). Instead of reimplementing them,
        // refuse: the public API reparses with the reference JS parser.
        if matches!(first, Some(b'$' | b'#' | b'?' | b'*' | b'%' | b'&' | b'+' | b'>' | b'\t'))
            || line.starts_with("--")
        {
            return Err(ParseError::new("DEFER_TO_REFERENCE",
                "Table line with a special form: handled by the reference parser"));
        }

        // Data line
        if !columns.is_empty() {
            let mut row: Vec<(&'a str, Value<'a>)> = Vec::with_capacity(columns.len());
            let mut col_idx = 0;
            for cell in Scanner::split_pipe(line_bytes) {
                if col_idx >= columns.len() { break; }
                let (col_name, sym) = columns[col_idx];
                let cell_str = Scanner::as_str(cell)?;
                let val = if cell_str == "~" || cell_str.is_empty() {
                    Value::Null
                } else {
                    cast_value(sym, cell_str)?
                };
                row.push((col_name, val));
                col_idx += 1;
            }
            if col_idx < columns.len() {
                return Err(ParseError::new("TABLE_MISSING_COLUMN",
                    format!("Table line has {} columns; expected {}", col_idx, columns.len())));
            }
            rows.push(Value::Map(row));
        }
    }

    Ok(Value::Array(rows))
}

// ── @Model ────────────────────────────────────────────────────────────────────

/// Reads the field declarations of a `@Model` (`$name`, `#age`, `$tags[]`)
/// up to the next directive. Errors and positions follow the JS lexer.
fn parse_model_block<'a>(scanner: &mut Scanner<'a>) -> Result<Vec<ModelField<'a>>, ParseError> {
    let mut fields = Vec::new();
    loop {
        if scanner.is_eof() { break; }
        let (line, column, offset) = scanner.snapshot();
        let peek_pos = scanner.pos + scanner.peek_indent();
        if peek_pos < scanner.src_len() && scanner.peek_byte_at(peek_pos) == b'@' { break; }

        let raw = Scanner::as_str(scanner.read_line())?;
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") { continue; }

        let sym = trimmed.as_bytes()[0];
        if !is_type_symbol(sym) {
            let ch = trimmed.chars().next().unwrap_or(' ');
            return Err(ParseError::new("UNKNOWN_SYMBOL", format!("Unknown symbol: \"{}\" — inside @Model, use $ # ? * % &", ch))
                .with_location(line, column, offset));
        }
        let rest = &trimmed[1..];
        if rest.contains('=') {
            return Err(ParseError::new("MODEL_FIELD_VALUE", format!("A @Model field takes no value: \"{}\"", trimmed))
                .with_location(line, column, offset));
        }
        let mut name = rest.trim();
        let is_array = name.ends_with("[]");
        if is_array { name = name[..name.len() - 2].trim_end(); }
        if name.is_empty() || name.contains(|c: char| c.is_whitespace() || c == '[' || c == ']') {
            return Err(ParseError::new("INVALID_IDENTIFIER", format!("Invalid field name in @Model: \"{}\"", trimmed))
                .with_location(line, column, offset));
        }
        fields.push(ModelField { name, symbol: sym, is_array });
    }
    Ok(fields)
}

// ── @Blob ─────────────────────────────────────────────────────────────────────

fn parse_blob_block<'a>(scanner: &mut Scanner<'a>) -> Result<Vec<u8>, ParseError> {
    let mut result: Vec<u8> = Vec::new();
    loop {
        if scanner.is_eof() { break; }
        let peek_pos = scanner.pos + scanner.peek_indent();
        if peek_pos < scanner.src_len() && scanner.peek_byte_at(peek_pos) == b'@' { break; }

        let line_bytes = scanner.read_line();
        let trimmed = Scanner::trim(line_bytes);
        if trimmed.is_empty() { continue; }
        // A line without `>` in a @Blob: JS gives an error (Rust used to ignore it).
        if trimmed[0] != b'>' { return Err(defer("@Blob line without >: handled by the reference parser")); }
        let content = Scanner::trim(&trimmed[1..]);
        if !result.is_empty() { result.push(b'\n'); }
        result.extend_from_slice(content);
    }
    Ok(result)
}

// ── Value conversion ──────────────────────────────────────────────────────────

fn is_type_symbol(ch: u8) -> bool {
    matches!(ch, b'$' | b'#' | b'?' | b'*' | b'%' | b'&')
}

fn cast_value<'a>(symbol: u8, raw: &'a str) -> Result<Value<'a>, ParseError> {
    if raw == "~" { return Ok(Value::Null); }
    match symbol {
        b'$' => cast_string(raw),
        b'#' => cast_number(raw),
        b'?' => cast_bool(raw),
        b'*' => cast_datetime(raw),
        b'%' => cast_map(raw),
        b'&' => cast_set(raw),
        _ => Err(ParseError::new("UNKNOWN_SYMBOL", format!("Unknown symbol: '{}'", symbol as char))),
    }
}

/// Value of a @Struct/@Route assignment. Same as `cast_value`, except
/// that `$field = [a, b]` becomes an Array (Data Model §8), like `castAssignment`
/// in JS. @Table cells use `cast_value` and stay text.
fn cast_assignment<'a>(symbol: u8, raw: &'a str) -> Result<Value<'a>, ParseError> {
    if is_inline_array(raw) {
        match symbol {
            b'$' => return cast_array(raw),
            b'#' | b'?' | b'*' => return cast_typed_array(symbol, raw),
            _ => {}
        }
    }
    cast_value(symbol, raw)
}

/// Typed list `#k = [1, 2]`, `?k = [1, 0]`, `*k = [dates]` (Data Model §8):
/// items split on `,`, trimmed, each with the rules of the symbol's
/// scalar; `~` is null and an empty item is an error (like `parseTypedArray` in JS).
fn cast_typed_array(symbol: u8, raw: &str) -> Result<Value<'_>, ParseError> {
    let inner = &raw[1..raw.len() - 1];
    let mut items = Vec::new();
    if inner.trim().is_empty() { return Ok(Value::Array(items)); }
    for item in inner.split(',') {
        let item = item.trim();
        if item.is_empty() {
            let code = match symbol { b'#' => "INVALID_NUMBER", b'?' => "INVALID_BOOLEAN", _ => "INVALID_DATETIME" };
            return Err(ParseError::new(code, format!("Empty item in a list: \"{}\"", raw)));
        }
        items.push(cast_value(symbol, item)?);
    }
    Ok(Value::Array(items))
}

/// `true` if `raw` (already trimmed) opens with `[` and closes with an
/// unescaped `]`. `"[a]"` (quoted) and `[a\]` are text.
pub(crate) fn is_inline_array(raw: &str) -> bool {
    let b = raw.as_bytes();
    b.len() >= 2 && b[0] == b'[' && b[b.len() - 1] == b']'
        && !crate::scanner::is_escaped(b, b.len() - 1, 0)
}

/// `[a, b, c]` → an Array of texts: splits on unescaped `,`, trims
/// and applies the string escapes to each item. `[]` → empty.
fn cast_array(raw: &str) -> Result<Value<'_>, ParseError> {
    split_items(&raw[1..raw.len() - 1])
}

/// Splits the bracketed content into text items (see `cast_array`).
fn split_items(inner: &str) -> Result<Value<'_>, ParseError> {
    let mut items = Vec::new();
    if inner.trim().is_empty() { return Ok(Value::Array(items)); }
    let bytes = inner.as_bytes();
    let mut start = 0;
    let mut at = 0;
    loop {
        let end = match memchr::memchr(b',', &bytes[at..]) {
            Some(offset) if crate::scanner::is_escaped(bytes, at + offset, start) => {
                at += offset + 1;
                continue;
            }
            Some(offset) => at + offset,
            None => bytes.len(),
        };
        items.push(unescape(inner[start..end].trim())?);
        if end >= bytes.len() { break; }
        start = end + 1;
        at = start;
    }
    Ok(Value::Array(items))
}

pub(crate) fn cast_string(raw: &str) -> Result<Value<'_>, ParseError> {
    let content = if raw.len() >= 2 && raw.starts_with('"') && raw.ends_with('"') {
        &raw[1..raw.len() - 1]
    } else {
        raw
    };
    unescape(content)
}

/// Applies the string escapes (`\n`, `\|`, `\,`…); with no `\`, returns the slice.
fn unescape(content: &str) -> Result<Value<'_>, ParseError> {
    if content.contains('\\') {
        let mut result = String::with_capacity(content.len());
        let mut chars = content.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch == '\\' {
                match chars.next() {
                    Some('n')  => result.push('\n'),
                    Some('r')  => result.push('\r'),
                    Some('t')  => result.push('\t'),
                    Some('|')  => result.push('|'),
                    Some(',')  => result.push(','),
                    Some('\\') => result.push('\\'),
                    Some(':')  => result.push(':'),
                    Some('[')  => result.push('['),
                    Some(']')  => result.push(']'),
                    Some('"')  => result.push('"'),
                    Some(c)    => {
                        return Err(ParseError::new("INVALID_ESCAPE", format!("Invalid escape sequence: \\{}", c)));
                    }
                    None       => {
                        return Err(ParseError::new("INVALID_ESCAPE", "Escape at the end of the string with no following character"));
                    }
                }
            } else {
                result.push(ch);
            }
        }
        Ok(Value::StrOwned(result))
    } else {
        Ok(Value::Str(content))
    }
}

pub(crate) fn cast_number(raw: &str) -> Result<Value<'static>, ParseError> {
    let trimmed = raw.trim();
    if trimmed.starts_with('+') {
        return Err(ParseError::new("INVALID_NUMBER", "Explicit plus sign not allowed"));
    }
    if trimmed == "NaN" {
        return Err(ParseError::new("NUMBER_NAN", "NaN is not allowed in DION"));
    }
    if trimmed == "Infinity" || trimmed == "-Infinity" {
        return Err(ParseError::new("NUMBER_INFINITY", "Infinity is not allowed in DION"));
    }
    if !is_decimal_number(trimmed.as_bytes()) {
        return Err(ParseError::new("INVALID_NUMBER", format!("Invalid number: \"{}\"", trimmed)));
    }

    let is_float = trimmed.contains('.') || trimmed.contains('e') || trimmed.contains('E');
    if !is_float {
        if let Ok(i) = lexical_core::parse::<i64>(trimmed.as_bytes()) {
            return Ok(Value::Int(i));
        }
        // Beyond i64: a float64, as JavaScript reads it.
    }
    // lexical-core: parses with the Eisel-Lemire algorithm, faster than
    // std's str::parse for the common case.
    let f: f64 = lexical_core::parse(trimmed.as_bytes())
        .map_err(|_| ParseError::new("INVALID_NUMBER", format!("Invalid number: \"{}\"", trimmed)))?;
    if !f.is_finite() {
        return Err(ParseError::new("NUMBER_INFINITY", "Infinity is not allowed in DION"));
    }
    Ok(Value::Float(f))
}

/// `-?\d+(\.\d+)?([eE][-+]?\d+)?`, the decimal form of the spec (no `.5`, `5.`, `0x10`).
fn is_decimal_number(b: &[u8]) -> bool {
    let mut i = 0;
    if b.first() == Some(&b'-') {
        i = 1;
    }
    let digits = |i: &mut usize| {
        let start = *i;
        while *i < b.len() && b[*i].is_ascii_digit() {
            *i += 1;
        }
        *i > start
    };
    if !digits(&mut i) {
        return false;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        if !digits(&mut i) {
            return false;
        }
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'-' || b[i] == b'+') {
            i += 1;
        }
        if !digits(&mut i) {
            return false;
        }
    }
    i == b.len()
}

pub(crate) fn cast_bool(raw: &str) -> Result<Value<'static>, ParseError> {
    match raw {
        "1" => Ok(Value::Bool(true)),
        "0" => Ok(Value::Bool(false)),
        _ => Err(ParseError::new("INVALID_BOOLEAN", format!("Invalid boolean: \"{}\". Use 1 (true) or 0 (false)", raw))),
    }
}

pub(crate) fn cast_datetime(raw: &str) -> Result<Value<'_>, ParseError> {
    let trimmed = raw.trim();
    let has_t = trimmed.contains('T') || trimmed.contains('t');
    if !has_t {
        return Err(ParseError::new("INVALID_DATETIME", format!("Invalid DateTime: \"{}\". Expected format: RFC 3339", trimmed)));
    }
    let has_tz = trimmed.ends_with('Z') || trimmed.ends_with('z') || {
        if trimmed.len() >= 6 {
            // Bytes, not a str slice: the last 6 bytes can start inside a
            // multi-byte character (e.g. a no-break space), which would panic.
            let all = trimmed.as_bytes();
            let bytes = &all[all.len() - 6..];
            (bytes[0] == b'+' || bytes[0] == b'-') && bytes[3] == b':'
        } else {
            false
        }
    };
    if !has_tz {
        return Err(ParseError::new("DATETIME_NO_TIMEZONE", format!("DateTime without a timezone: \"{}\". A timezone is required", trimmed)));
    }

    if trimmed.len() < 19 {
        return Err(ParseError::new("INVALID_DATETIME", format!("DateTime too short: \"{}\"", trimmed)));
    }
    let b = trimmed.as_bytes();
    if b[4] != b'-' || b[7] != b'-' || (b[10] != b'T' && b[10] != b't') || b[13] != b':' || b[16] != b':' {
        return Err(ParseError::new("INVALID_DATETIME", format!("Invalid date format: \"{}\"", trimmed)));
    }
    // JS validates with `new Date` (which refuses, e.g., "2026-0z-06" or month 13).
    // Here only the strict form YYYY-MM-DDTHH:MM:SS[.frac](Z|±HH:MM) passes, with
    // ranges that `new Date` always accepts; the rest goes to JS (Rust used
    // to accept invalid digits that JS refused).
    if !strict_rfc3339(b) {
        return Err(ParseError::new("INVALID_DATETIME", format!("Invalid DateTime: \"{}\"", trimmed)));
    }

    Ok(Value::DateTime(trimmed))
}

fn strict_rfc3339(b: &[u8]) -> bool {
    let num = |from: usize, len: usize| -> Option<u32> {
        let s = b.get(from..from + len)?;
        if !s.iter().all(u8::is_ascii_digit) { return None; }
        Some(s.iter().fold(0, |n, d| n * 10 + u32::from(d - b'0')))
    };
    let (Some(_), Some(mo), Some(d), Some(h), Some(mi), Some(s)) =
        (num(0, 4), num(5, 2), num(8, 2), num(11, 2), num(14, 2), num(17, 2)) else { return false };
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || s > 59 { return false; }
    let mut i = 19;
    if b.get(i) == Some(&b'.') {
        i += 1;
        let start = i;
        while b.get(i).is_some_and(u8::is_ascii_digit) { i += 1; }
        if i == start { return false; }
    }
    match b.get(i) {
        Some(b'Z' | b'z') => i + 1 == b.len(),
        Some(b'+' | b'-') => {
            i + 6 == b.len() && b[i + 3] == b':'
                && num(i + 1, 2).is_some_and(|th| th <= 23) && num(i + 4, 2).is_some_and(|tm| tm <= 59)
        }
        _ => false,
    }
}

/// Position of the next unescaped `ch` in `s[from..]`, or `s.len()`.
fn find_unescaped(s: &[u8], ch: u8, from: usize) -> usize {
    let mut at = from;
    while let Some(o) = memchr::memchr(ch, &s[at..]) {
        let pos = at + o;
        if !crate::scanner::is_escaped(s, pos, from) { return pos; }
        at = pos + 1;
    }
    s.len()
}

/// `%field = a:1, b:2`: pairs split on unescaped `,`, the key up to the first
/// unescaped `:`, escapes applied (like `parseMap` in JS). A key with an escape
/// is left to the reference parser (`Value::Map` keys are slices).
fn cast_map(raw: &str) -> Result<Value<'_>, ParseError> {
    let mut map = Vec::new();
    let b = raw.as_bytes();
    let mut start = 0;
    while start <= b.len() {
        let end = find_unescaped(b, b',', start);
        let pair = &raw[start..end];
        start = end + 1;
        let colon = find_unescaped(pair.as_bytes(), b':', 0);
        if colon == pair.len() { continue; }
        let k = pair[..colon].trim();
        if k.is_empty() { continue; }
        if k.contains('\\') {
            return Err(ParseError::new("DEFER_TO_REFERENCE",
                "Map key with an escape: handled by the reference parser"));
        }
        check_forbidden_key(k)?;
        map.push((k, unescape(pair[colon + 1..].trim())?));
    }
    Ok(Value::Map(map))
}

/// `&field = [a, b]` (or `a, b`): items with the inline array rules, no
/// empty items and no repeats (the first occurrence sets the order).
fn cast_set(raw: &str) -> Result<Value<'_>, ParseError> {
    let str = raw.trim();
    let inner = if is_inline_array(str) { &str[1..str.len() - 1] } else { str };
    let Value::Array(all) = split_items(inner)? else { unreachable!() };
    let mut items = Vec::with_capacity(all.len());
    // HashSet instead of Vec::contains: O(1) dedup per item, not O(n²).
    let mut seen = std::collections::HashSet::new();
    for item in all {
        let text: &str = match &item {
            Value::Str(s) => s,
            Value::StrOwned(s) => s.as_str(),
            _ => unreachable!(),
        };
        if text.is_empty() || !seen.insert(text.to_owned()) { continue; }
        items.push(item);
    }
    Ok(Value::Array(items))
}

// Scanner extension for direct access to src_len and peek_byte_at
impl<'a> Scanner<'a> {
    pub fn src_len(&self) -> usize { self.src.len() }
    pub fn peek_byte_at(&self, pos: usize) -> u8 { self.src.get(pos).copied().unwrap_or(0) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nonce_and_schema_directives() {
        let fp = "a".repeat(64);
        let input = format!(
            "@Nonce[2026-11-23T10:00:00.5-03:00] req:1\n@Schema[Usuario] {fp}\n@Schema[Usuario] {}\n@Struct[a]\n#b = 1\n",
            "b".repeat(64)
        );
        let doc = parse_document(&input).unwrap();
        let nonce = doc.metadata.nonce.as_ref().unwrap();
        assert_eq!((nonce.time, nonce.id), ("2026-11-23T10:00:00.5-03:00", "req:1"));
        // When a model repeats, the last one wins
        assert_eq!(doc.metadata.schema, vec![("Usuario", "b".repeat(64).as_str())]);

        for bad in [
            "@Nonce[2026-11-23T10:00:00] a".to_string(),
            "@Nonce[2026-11-23T10:00:00Z]".to_string(),
            "@Nonce[2026-11-23T10:00:00.1234567890Z] a".to_string(),
        ] {
            assert_eq!(parse_document(&format!("{bad}\n")).unwrap_err().code, "INVALID_NONCE", "{bad}");
        }
        for bad in [format!("@Schema[1x] {fp}"), format!("@Schema[__proto__] {fp}"), "@Schema[U] ABC".to_string()] {
            assert_eq!(parse_document(&format!("{bad}\n")).unwrap_err().code, "INVALID_SCHEMA_REF", "{bad}");
        }
    }

    #[test]
    fn test_parse_simple_struct() {
        let input = "@Struct[config]\n$host = localhost\n#port = 8080\n?debug = 1\n";
        let doc = parse_document(input).unwrap();
        assert_eq!(doc.data.len(), 1);
        let (name, val) = &doc.data[0];
        assert_eq!(*name, "config");
        if let Value::Map(fields) = val {
            assert_eq!(fields.len(), 3);
            assert_eq!(fields[0].0, "host");
            assert_eq!(fields[1].0, "port");
            assert_eq!(fields[2].0, "debug");
        } else {
            panic!("Expected Map");
        }
    }

    fn texts(v: &Value) -> Vec<String> {
        let Value::Array(items) = v else { panic!("Expected Array, got {v:?}") };
        items.iter().map(|i| match i {
            Value::Str(s) => s.to_string(),
            Value::StrOwned(s) => s.clone(),
            other => panic!("{other:?}"),
        }).collect()
    }

    #[test]
    fn test_inline_array_in_struct() {
        let doc = parse_document(concat!(
            "@Struct[a]\n",
            "  $tags = [a, b, a, c]\n",
            "  $empty = []\n",
            r"  $esc = [a\, b, c\]d]", "\n",
            "  $quoted = \"[x, y]\"\n",
            r"  $not = [a\]", "\n",
        )).unwrap();
        let Value::Map(f) = &doc.data[0].1 else { panic!("Expected Map") };
        assert_eq!(texts(&f[0].1), vec!["a", "b", "a", "c"]);
        assert!(texts(&f[1].1).is_empty());
        assert_eq!(texts(&f[2].1), vec!["a, b", "c]d"]);
        assert!(matches!(f[3].1, Value::Str("[x, y]")));
        assert!(matches!(&f[4].1, Value::StrOwned(s) if s == "[a]"));
    }

    #[test]
    fn test_typed_lists() {
        let doc = parse_document(concat!(
            "@Struct[a]\n",
            "  #n = [1, 2.5, ~]\n",
            "  ?b = [1, 0]\n",
            "  *d = [2026-01-01T00:00:00Z]\n",
            "  #empty = []\n",
        )).unwrap();
        let Value::Map(f) = &doc.data[0].1 else { panic!("Expected Map") };
        let Value::Array(n) = &f[0].1 else { panic!() };
        assert!(matches!(n[..], [Value::Int(1), Value::Float(x), Value::Null] if x == 2.5));
        let Value::Array(b) = &f[1].1 else { panic!() };
        assert!(matches!(b[..], [Value::Bool(true), Value::Bool(false)]));
        let Value::Array(d) = &f[2].1 else { panic!() };
        assert!(matches!(d[..], [Value::DateTime("2026-01-01T00:00:00Z")]));
        let Value::Array(v) = &f[3].1 else { panic!() };
        assert!(v.is_empty());

        for (bad, code) in [
            ("#x = [1, , 2]", "INVALID_NUMBER"),
            ("#x = [1, a]", "INVALID_NUMBER"),
            ("?x = [1, 2]", "INVALID_BOOLEAN"),
            ("*x = [2026-01-01T00:00:00]", "DATETIME_NO_TIMEZONE"),
        ] {
            let err = parse_document(&format!("@Struct[a]\n  {bad}\n")).unwrap_err();
            assert_eq!(err.code, code, "{bad}");
        }
    }

    #[test]
    fn test_nested_header() {
        // A header with an object and a list (decision 3.7): the list sits at its
        // position among the keys; a record with no items has an empty list.
        let doc = parse_document(concat!(
            "@Table[p] #id | +c($name | +e($state)) | +items[]($sku | +parts[](#n)) | ?ok\n",
            "1 | Ana | PE | 1\n",
            "  A\n",
            "    5\n",
            "  // comment\n",
            "  B\n",
            "2 | Bia | ~ | 0\n",
            "@Struct[s]\n",
            "  +l[] #id|+o($x)\n",
            "    9|y\n",
            "  $z = 1\n",
        )).unwrap();
        let Value::Array(rows) = &doc.data[0].1 else { panic!("Expected Array") };
        assert_eq!(rows.len(), 2);
        let Value::Map(first) = &rows[0] else { panic!() };
        assert_eq!(first.iter().map(|(k, _)| *k).collect::<Vec<_>>(), ["id", "c", "items", "ok"]);
        let Value::Array(items) = &first[2].1 else { panic!("Expected items") };
        assert_eq!(items.len(), 2);
        let Value::Map(a) = &items[0] else { panic!() };
        assert!(matches!(&a[1].1, Value::Array(p) if p.len() == 1));
        let Value::Map(second) = &rows[1] else { panic!() };
        assert!(matches!(&second[2].1, Value::Array(v) if v.is_empty()));
        let Value::Map(s) = &doc.data[1].1 else { panic!() };
        assert_eq!(s.iter().map(|(k, _)| *k).collect::<Vec<_>>(), ["l", "z"]);
        // Refused forms (JS gives the canonical error).
        for bad in [
            "@Table[p] +c($n|+l[](#a))|#id\n",
            "@Table[p] +l[](#a)|+m[](#b)|#id\n",
            "@Table[p] #id|+l[](#a)\n1\n  2\n 3\n",
            "@Table[p] #id|+c($a)\n1|x\n  2|y\n",
            "@Table[p] #id|+c($a)|$c\n1|x|y\n", // a repeated name at the same level
        ] {
            assert!(parse_document(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn test_record_lists() {
        // A list at the top of the block, an empty item, an item that starts with an object and
        // a list inside an object (decision 3.6).
        let doc = parse_document(concat!(
            "@Struct[p]\n",
            "  - #id = 1\n",
            "    +c:\n",
            "      $name = Ana\n",
            "    ?ok = 1\n",
            "  // comment\n",
            "  -\n",
            "  - +o:\n",
            "      $a = x\n",
            "    +l:\n",
            "      - y=2\n",
            "@Struct[q]\n",
            "  -- \n",
            "  $z = 1\n",
        )).unwrap();
        let Value::Array(items) = &doc.data[0].1 else { panic!("Expected Array") };
        assert_eq!(items.len(), 3);
        let Value::Map(first) = &items[0] else { panic!() };
        assert_eq!(first.iter().map(|(k, _)| *k).collect::<Vec<_>>(), ["id", "c", "ok"]);
        assert!(matches!(&items[1], Value::Map(m) if m.is_empty()));
        let Value::Map(third) = &items[2] else { panic!() };
        let Value::Array(inner) = &third[1].1 else { panic!("Expected inner list") };
        assert!(matches!(&inner[0], Value::Map(m) if matches!(m[..], [("y", Value::Int(2))])));
        // `--` at the top of the block is ignored, as in JS (it used to end the block).
        let Value::Map(q) = &doc.data[1].1 else { panic!() };
        assert_eq!(q.len(), 1);

        for bad in [
            "@Struct[s]\n  $a = 1\n  - $b = 2\n",
            "@Struct[s]\n  +l:\n    - $a = 1\n   $b = 2\n",
            "@Struct[s]\n  +l:\n    - Notebook\n",
            "@Route[api]\n  - $a = 1\n",
        ] {
            assert_eq!(parse_document(bad).unwrap_err().code, "INVALID_LIST_ITEM", "{bad}");
        }
    }

    #[test]
    fn test_datetime_multibyte_near_end_does_not_panic() {
        // The timezone check looks at the last 6 bytes; a no-break space there
        // used to split a character and panic.
        assert!(cast_datetime("2026-12-31T23:59:59.5+\u{a0}03:00").is_err());
        assert!(parse_document("@Struct[s]\n  *d = 2026-12-31T23:59:59.5+\u{a0}03:00\n").is_err());
    }

    #[test]
    fn test_close_marker_pops_one_level() {
        // `--` closes only the innermost object, even in its own column, and a
        // comment at a shallower column closes nothing (same as JS).
        let keys = |src: &str| -> Vec<String> {
            let doc = parse_document(src).unwrap();
            let Value::Map(t) = &doc.data[0].1 else { panic!() };
            let Value::Map(o) = &t[0].1 else { panic!() };
            o.iter().map(|(k, _)| k.to_string()).collect()
        };
        assert_eq!(keys("@Struct[t]\n  +o:\n      +e:\n      --\n    c=1\n  z=2\n"), ["e", "c"]);
        assert_eq!(keys("@Struct[t]\n  +o:\n    +b:\n      y=1\n// note\n  --\n    z=2\n"), ["b", "z"]);
    }

    #[test]
    fn test_inline_array_not_in_table_cell() {
        let doc = parse_document("@Table[t] $s\n[a, b]\n@Struct[z]\n  #a = 1\n").unwrap();
        let Value::Array(rows) = &doc.data[0].1 else { panic!("Expected Array") };
        let Value::Map(cells) = &rows[0] else { panic!("Expected Map") };
        assert!(matches!(cells[0].1, Value::Str("[a, b]")));
    }

    #[test]
    fn test_table_escaped_pipe() {
        // A block after the table forces the generic parser (not the typed one).
        let doc = parse_document(concat!("@Table[t] $s | #n\n", r"x\|y | 1", "\n@Struct[z]\n  #a = 1\n")).unwrap();
        let (_, val) = &doc.data[0];
        let Value::Array(rows) = val else { panic!("Expected Array") };
        let Value::Map(cells) = &rows[0] else { panic!("Expected Map") };
        match &cells[0].1 {
            Value::Str(s) => assert_eq!(*s, "x|y"),
            Value::StrOwned(s) => assert_eq!(s, "x|y"),
            other => panic!("{other:?}"),
        }
        assert!(matches!(cells[1].1, Value::Int(1)));
    }

    #[test]
    fn test_parse_model_block() {
        let doc = parse_document("@Model[User]
  $name
  // comment
  &groups[]
#age
@Struct[x]
  #a = 1
").unwrap();
        assert_eq!(doc.models.len(), 1);
        let m = &doc.models[0];
        assert_eq!(m.name, "User");
        let got: Vec<(&str, u8, bool)> = m.fields.iter().map(|f| (f.name, f.symbol, f.is_array)).collect();
        assert_eq!(got, vec![("name", b'$', false), ("groups", b'&', true), ("age", b'#', false)]);
        assert_eq!(doc.data.len(), 1);
    }

    #[test]
    fn test_parse_model_rejects_value() {
        let err = parse_document("@Model[U]
  $name = x
").unwrap_err();
        assert_eq!(err.code, "MODEL_FIELD_VALUE");
        assert_eq!(err.line, 2);
    }

    #[test]
    fn test_validate_valid() {
        let input = "@Struct[x]\n$a = b\n";
        assert!(validate_document(input).is_ok());
    }

    /// What the JS parser reads with rules this parser does not reproduce is
    /// deferred (before: BOM and text outside a block accepted, a line without `>` in a
    /// @Blob ignored, `" x"` instead of `"x"`...).
    #[test]
    fn defers_what_js_reads_differently() {
        for input in [
            "\u{feff}@Struct[s]\n$a = 1\n",
            "loose text\n@Struct[s]\n$a = 1\n",
            "--\n",
            ">",
            "@Blob[b]\n> a\nsem marcador\n",
            "@Struct[s\n$a = 1\n",
            "@Table[t]\nx\n",
            "@Table[t] ]q\nx\n",
            "@Table[t] $a\\|b\nx\n",
            "@Struct[s]\n\r$a = 1\n",
            "@Struct[s]\n$a = x\u{a0}\n",
            "@Table[t] $a\n\tx\n",
        ] {
            let err = parse_document(input).unwrap_err();
            assert_eq!(err.code, "DEFER_TO_REFERENCE", "{:?}", input);
        }
        assert!(parse_document("@Struct[s]\r\n$a = 1\r\n// c\r\n").is_ok());
        assert!(parse_document("@Struct[s]\n$city = São Paulo\n").is_ok());
    }

    #[test]
    fn test_cast_number_int() {
        let v = cast_number("42").unwrap();
        assert!(matches!(v, Value::Int(42)));
    }

    #[test]
    fn test_cast_number_float() {
        let v = cast_number("3.14").unwrap();
        assert!(matches!(v, Value::Float(_)));
    }

    #[test]
    fn test_cast_number_negative_int() {
        assert!(matches!(cast_number("-42").unwrap(), Value::Int(-42)));
    }

    #[test]
    fn test_cast_number_exponential() {
        let v1 = cast_number("1.5e10").unwrap();
        assert!(matches!(v1, Value::Float(f) if (f - 1.5e10).abs() < f64::EPSILON));
        let v2 = cast_number("2.3E-4").unwrap();
        assert!(matches!(v2, Value::Float(f) if (f - 2.3E-4).abs() < 1e-10));
    }

    #[test]
    fn test_cast_number_zero_variants() {
        assert!(matches!(cast_number("0").unwrap(), Value::Int(0)));
        assert!(matches!(cast_number("0.0").unwrap(), Value::Float(f) if f == 0.0));
        assert!(matches!(cast_number("-0.0").unwrap(), Value::Float(f) if f == 0.0));
    }

    #[test]
    fn test_cast_number_large_int() {
        let v = cast_number("9007199254740993").unwrap();
        assert!(matches!(v, Value::Int(9007199254740993)));
    }

    #[test]
    fn test_cast_number_invalid_still_rejected() {
        assert!(cast_number("+42").is_err());
        assert!(cast_number("NaN").is_err());
        assert!(cast_number("Infinity").is_err());
        assert!(cast_number("-Infinity").is_err());
        assert!(cast_number("abc").is_err());
    }

    #[test]
    fn test_cast_bool() {
        assert!(matches!(cast_bool("1").unwrap(), Value::Bool(true)));
        assert!(matches!(cast_bool("0").unwrap(), Value::Bool(false)));
        assert!(cast_bool("yes").is_err());
    }

    #[test]
    fn test_cast_set_dedup_preserves_first_occurrence_order() {
        let v = cast_set("[b, a, b, c, a]").unwrap();
        if let Value::Array(items) = v {
            let strs: Vec<&str> = items.iter().map(|i| i.as_str().unwrap()).collect();
            assert_eq!(strs, vec!["b", "a", "c"]);
        } else {
            panic!("Expected Array");
        }
    }

    #[test]
    fn test_max_depth_enforced_without_stack_overflow() {
        let mut deep = String::from("@Struct[s]\n");
        for i in 0..70 {
            for _ in 0..i { deep.push(' '); }
            deep.push_str("+a:\n");
        }
        let err = parse_document(&deep).unwrap_err();
        assert_eq!(err.code, "LIMIT_DEPTH");
    }
}
