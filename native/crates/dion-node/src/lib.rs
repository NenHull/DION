use napi_derive::napi;
use napi::{Env, JsObject, Property, Result, Error, Status};
use napi::bindgen_prelude::{Buffer, Float64Array, Uint8Array};
use dion_core::{parse_table_columnar, parse_fast_header, parse_document, validate_document};

// ── Helpers ───────────────────────────────────────────────────────────────────

use std::panic::{catch_unwind, AssertUnwindSafe};

/// Runs `f` and turns a Rust panic into `Err(message)`. A panic that crossed
/// the N-API boundary would abort the Node process; caught here, it becomes an
/// answer the JS side already handles (an error, `valid: false` or no match),
/// and the JS parser, which is the reference, reads the document.
fn caught<T>(f: impl FnOnce() -> T) -> std::result::Result<T, String> {
    catch_unwind(AssertUnwindSafe(f)).map_err(|payload| {
        payload.downcast_ref::<&str>().map(|s| s.to_string())
            .or_else(|| payload.downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "unknown panic".to_string())
    })
}

fn panic_error(msg: &str) -> Error {
    Error::new(
        Status::GenericFailure,
        format!("[DEFER_TO_REFERENCE] Internal error in the Rust accelerator ({}); handled by the reference parser", msg),
    )
}

/// `caught` for functions that return `Result`: a panic becomes a
/// DEFER_TO_REFERENCE error, which the JS side redoes with its own parser.
fn guard<T>(f: impl FnOnce() -> Result<T>) -> Result<T> {
    caught(f).unwrap_or_else(|msg| Err(panic_error(&msg)))
}

fn buf_to_str(buf: &Buffer) -> Result<String> {
    std::str::from_utf8(buf.as_ref())
        .map(|s| s.to_string())
        .map_err(|e| Error::new(Status::InvalidArg, format!("Buffer is not valid UTF-8: {}", e)))
}

fn unescape_str(raw: &str) -> String {
    if raw.contains('\\') {
        let mut result = String::with_capacity(raw.len());
        let mut chars = raw.chars().peekable();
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
                    Some(c)    => { result.push('\\'); result.push(c); }
                    None       => result.push('\\'),
                }
            } else {
                result.push(ch);
            }
        }
        result
    } else {
        raw.to_string()
    }
}

// ── parse_table_native ────────────────────────────────────────────────────────

/// Parses a DION @Table in columnar form (Rust).
/// Takes a JS string OR a Buffer, to avoid the UTF-8 conversion overhead.
///
/// For numeric columns (symbol '#') it returns a native Float64Array
/// instead of Array<String>, which cuts GC allocations for the consumer.
#[napi]
pub fn parse_table_native(env: Env, input: String) -> Result<JsObject> {
    guard(|| _parse_table_impl(env, &input))
}

/// Variant that takes a Buffer directly (zero-copy UTF-8).
#[napi]
pub fn parse_table_native_buf(env: Env, buf: Buffer) -> Result<JsObject> {
    let text = buf_to_str(&buf)?;
    guard(|| _parse_table_impl(env, &text))
}

fn _parse_table_impl(env: Env, input: &str) -> Result<JsObject> {
    let table = parse_table_columnar(input)
        .map_err(|e| Error::new(Status::InvalidArg, e))?;

    let mut obj = env.create_object()?;
    obj.set("name", env.create_string(table.name)?)?;
    obj.set("rowCount", env.create_int32(table.row_count as i32)?)?;

    let mut cols_arr  = env.create_array(table.columns.len() as u32)?;
    let mut types_arr = env.create_array(table.columns.len() as u32)?;
    let mut data_obj  = env.create_object()?;
    let mut validity_obj = env.create_object()?;

    for (idx, col) in table.columns.iter().enumerate() {
        cols_arr.set(idx as u32, env.create_string(col.name)?)?;
        types_arr.set(idx as u32, env.create_string(&col.symbol.to_string())?)?;

        // Positional access: `data` has exactly one entry per column,
        // in the same order as `columns` (see `parse_schema`/`ColumnarTable`).
        let vals = &table.data[idx];
        if col.symbol == '#' {
            let mut values = Vec::with_capacity(vals.len());
            let mut validity = Vec::with_capacity(vals.len());
            for val in vals {
                if *val == "~" || val.is_empty() {
                    values.push(0.0);
                    validity.push(0);
                } else if let Ok(num) = val.parse::<f64>() {
                    values.push(num);
                    validity.push(1);
                } else {
                    values.push(0.0);
                    validity.push(0);
                }
            }
            data_obj.set(col.name, Float64Array::new(values))?;
            validity_obj.set(col.name, Uint8Array::new(validity))?;
        } else if col.symbol == '?' {
            let mut values = Vec::with_capacity(vals.len());
            let mut validity = Vec::with_capacity(vals.len());
            for val in vals {
                if *val == "~" || val.is_empty() {
                    values.push(0);
                    validity.push(0);
                } else if *val == "1" {
                    values.push(1);
                    validity.push(1);
                } else if *val == "0" {
                    values.push(0);
                    validity.push(1);
                } else {
                    values.push(0);
                    validity.push(0);
                }
            }
            data_obj.set(col.name, Uint8Array::new(values))?;
            validity_obj.set(col.name, Uint8Array::new(validity))?;
        } else if col.symbol == '$' {
            let mut val_arr = env.create_array(vals.len() as u32)?;
            for (v_idx, val) in vals.iter().enumerate() {
                if *val == "~" {
                    val_arr.set(v_idx as u32, env.get_null()?)?;
                } else {
                    let unescaped = unescape_str(val);
                    val_arr.set(v_idx as u32, env.create_string(&unescaped)?)?;
                }
            }
            data_obj.set(col.name, val_arr)?;
        } else {
            let mut val_arr = env.create_array(vals.len() as u32)?;
            for (v_idx, val) in vals.iter().enumerate() {
                if *val == "~" {
                    val_arr.set(v_idx as u32, env.get_null()?)?;
                } else {
                    val_arr.set(v_idx as u32, env.create_string(val)?)?;
                }
            }
            data_obj.set(col.name, val_arr)?;
        }
    }

    obj.set("columns", cols_arr)?;
    obj.set("types", types_arr)?;
    obj.set("data", data_obj)?;
    obj.set("validity", validity_obj)?;

    Ok(obj)
}

// ── parse_document_native ─────────────────────────────────────────────────────

/// Parses a generic DION document (Struct + Table + Blob) in Rust.
/// Gradually replaces src/parser/parser.js on the hot path.
/// Returns { metadata: object, data: object }, the same shape as the JS parser.
#[napi]
pub fn parse_document_native(env: Env, input: String) -> Result<JsObject> {
    guard(|| _parse_document_impl(env, &input))
}

/// Variant with a Buffer input.
#[napi]
pub fn parse_document_native_buf(env: Env, buf: Buffer) -> Result<JsObject> {
    let text = buf_to_str(&buf)?;
    guard(|| _parse_document_impl(env, &text))
}

fn _parse_document_impl(env: Env, input: &str) -> Result<JsObject> {
    let doc = parse_document(input)
        .map_err(|e| Error::new(Status::InvalidArg, e.to_string()))?;

    let mut root = env.create_object()?;

    // metadata
    let mut meta = env.create_object()?;
    if let Some(route) = &doc.metadata.route {
        let route_obj = build_js_map(env, route)?;
        meta.set("route", route_obj)?;
    }
    if let Some(sign) = &doc.metadata.sign {
        let mut sign_obj = env.create_object()?;
        sign_obj.set("algo", env.create_string(sign.algo)?)?;
        sign_obj.set("hash", env.create_string(sign.hash)?)?;
        meta.set("sign", sign_obj)?;
    }
    if let Some(enc) = &doc.metadata.encrypt {
        let mut enc_obj = env.create_object()?;
        enc_obj.set("algo", env.create_string(enc.algo)?)?;
        meta.set("encrypt", enc_obj)?;
    }
    if let Some(nonce) = &doc.metadata.nonce {
        let mut nonce_obj = env.create_object()?;
        nonce_obj.set("time", env.create_string(nonce.time)?)?;
        nonce_obj.set("id", env.create_string(nonce.id)?)?;
        meta.set("nonce", nonce_obj)?;
    }
    if !doc.metadata.schema.is_empty() {
        let mut schema_obj = env.create_object()?;
        for (name, fingerprint) in &doc.metadata.schema {
            schema_obj.set(*name, env.create_string(fingerprint)?)?;
        }
        meta.set("schema", schema_obj)?;
    }
    root.set("metadata", meta)?;

    // data: through define_properties (1 N-API call for all the fields, instead
    // of 1 `.set()` call per field).
    let mut data = build_js_map(env, &doc.data)?;
    // @Model: same contract as the JS parser, `data["__model__<name>"] =
    // { name, fields: [{ name, symbol, isArray }] }`.
    for model in &doc.models {
        let mut model_obj = env.create_object()?;
        model_obj.set("name", env.create_string(model.name)?)?;
        let mut fields = env.create_array_with_length(model.fields.len())?;
        for (i, f) in model.fields.iter().enumerate() {
            let mut field = env.create_object()?;
            field.set("name", env.create_string(f.name)?)?;
            let mut sym_buf = [0u8; 4];
            field.set("symbol", env.create_string((f.symbol as char).encode_utf8(&mut sym_buf))?)?;
            field.set("isArray", env.get_boolean(f.is_array)?)?;
            fields.set_element(i as u32, field)?;
        }
        model_obj.set("fields", fields)?;
        data.set(format!("__model__{}", model.name).as_str(), model_obj)?;
    }
    root.set("data", data)?;

    Ok(root)
}

// ── validate_native ───────────────────────────────────────────────────────────

/// Validates a DION text without building a JS tree.
/// Returns { valid: bool, error: string | null }.
/// Much faster than parseDocumentNative, for gateways and middleware.
#[napi]
pub fn validate_native(env: Env, input: String) -> Result<JsObject> {
    _validate_impl(env, &input)
}

/// Variant with a Buffer input.
#[napi]
pub fn validate_native_buf(env: Env, buf: Buffer) -> Result<JsObject> {
    let text = buf_to_str(&buf)?;
    _validate_impl(env, &text)
}

fn _validate_impl(env: Env, input: &str) -> Result<JsObject> {
    let mut obj = env.create_object()?;
    // A panic answers "not valid": validate() then asks the JS parser.
    let checked = match caught(|| validate_document(input)) {
        Ok(result) => result,
        Err(msg) => {
            obj.set("valid", env.get_boolean(false)?)?;
            obj.set("error", env.create_string(&panic_error(&msg).reason)?)?;
            return Ok(obj);
        }
    };
    match checked {
        Ok(()) => {
            obj.set("valid", env.get_boolean(true)?)?;
            obj.set("error", env.get_null()?)?;
        }
        Err(e) => {
            obj.set("valid", env.get_boolean(false)?)?;
            obj.set("error", env.create_string(&e.to_string())?)?;
            obj.set("line", env.create_int32(e.line as i32)?)?;
            obj.set("column", env.create_int32(e.column as i32)?)?;
            obj.set("offset", env.create_int32(e.offset as i32)?)?;
        }
    }
    Ok(obj)
}

// ── parse_fast_header_native ──────────────────────────────────────────────────

#[napi]
pub fn parse_fast_header_native(env: Env, buf: Buffer) -> Result<JsObject> {
    let (hdr, read_bytes) = guard(|| parse_fast_header(&buf)
        .map_err(|e| Error::new(Status::InvalidArg, e.to_string())))?;

    let mut obj = env.create_object()?;
    obj.set("version",   env.create_int32(hdr.version as i32)?)?;
    obj.set("profile",   env.create_int32(hdr.profile as i32)?)?;
    obj.set("flags",     env.create_int32(hdr.flags as i32)?)?;
    obj.set("colCount",  env.create_int32(hdr.col_count as i32)?)?;
    obj.set("extLen",    env.create_int32(hdr.ext_len as i32)?)?;
    obj.set("bytesRead", env.create_int32(read_bytes as i32)?)?;

    if let Some(pl) = hdr.payload_len {
        obj.set("payloadLen", env.create_int64(pl as i64)?)?;
    }
    if let Some(sid) = hdr.schema_id {
        obj.set("schemaId", env.create_int64(sid as i64)?)?;
    }
    if let Some(rc) = hdr.row_count {
        obj.set("rowCount", env.create_int64(rc as i64)?)?;
    }
    if let Some(chk) = hdr.checksum {
        obj.set("checksum", env.create_int64(chk as i64)?)?;
    }

    Ok(obj)
}

// ── Value → JS converters ─────────────────────────────────────────────────────

use dion_core::value::Value;
use napi::JsUnknown;

fn value_to_js(env: Env, val: &Value<'_>) -> Result<JsUnknown> {
    match val {
        Value::Null           => Ok(env.get_null()?.into_unknown()),
        Value::Bool(b)        => Ok(env.get_boolean(*b)?.into_unknown()),
        Value::Int(i)         => Ok(env.create_int64(*i)?.into_unknown()),
        Value::Float(f)       => Ok(env.create_double(*f)?.into_unknown()),
        Value::Str(s)         => Ok(env.create_string(s)?.into_unknown()),
        Value::StrOwned(s)    => Ok(env.create_string(s)?.into_unknown()),
        Value::DateTime(s)    => Ok(env.create_string(s)?.into_unknown()),
        Value::Array(items) => {
            let mut arr = env.create_array(items.len() as u32)?;
            for (i, item) in items.iter().enumerate() {
                arr.set(i as u32, value_to_js(env, item)?)?;
            }
            let obj = arr.coerce_to_object()?;
            Ok(obj.into_unknown())
        }
        Value::Map(fields) => {
            let obj = build_js_map(env, fields)?;
            Ok(obj.into_unknown())
        }
        Value::Blob(bytes) => {
            let s = std::str::from_utf8(bytes)
                .map_err(|e| Error::new(Status::InvalidArg, format!("Blob is not valid UTF-8: {}", e)))?;
            Ok(env.create_string(s)?.into_unknown())
        }
    }
}

/// Builds a JS object from (key, value) pairs with
/// `define_properties` (a single `napi_define_properties`) instead of one
/// `.set()` call per field. Each sequential `set_named_property` makes V8
/// move the object's hidden class once per property; the batch avoids
/// paying that cost per field. It matters most for documents with nested structs of
/// many fields (Profile B).
fn build_js_map(env: Env, fields: &[(&str, Value<'_>)]) -> Result<JsObject> {
    let mut obj = env.create_object()?;
    let mut values = Vec::with_capacity(fields.len());
    for (k, v) in fields {
        values.push((*k, value_to_js(env, v)?));
    }
    let mut props = Vec::with_capacity(values.len());
    for (k, v) in &values {
        props.push(Property::new(k)?.with_value(v));
    }
    obj.define_properties(&props)?;
    Ok(obj)
}

// ── parse_table_typed_native ──────────────────────────────────────────────────
//
// @Table fast path: returns whole columns (Float64Array, Uint8Array,
// dictionary + Uint32Array, one text + offsets) instead of one JS value per
// cell. JS builds the rows with a generated function (src/fast-table.js).
// Returns `null` when the document is not a plain @Table; the caller uses
// the generic parser.

use dion_core::TypedColumn;
use napi::bindgen_prelude::Either;
use napi::bindgen_prelude::Uint32Array;

#[napi]
pub fn parse_table_typed_native(env: Env, input: String) -> Result<JsUnknown> {
    guard(|| _parse_table_typed_impl(env, &input))
}

#[napi]
pub fn parse_table_typed_native_buf(env: Env, buf: Buffer) -> Result<JsUnknown> {
    let text = std::str::from_utf8(buf.as_ref())
        .map_err(|e| Error::new(Status::InvalidArg, format!("Buffer is not valid UTF-8: {}", e)))?;
    guard(|| _parse_table_typed_impl(env, text))
}

/// A limit from JS (a number, may be Infinity) → usize.
fn limit_from_js(v: f64) -> usize {
    if v.is_nan() || v < 0.0 { 0 } else if v >= usize::MAX as f64 { usize::MAX } else { v as usize }
}

/// Same as `parse_table_typed_native`, with the user's limits
/// (`maxDocumentBytes`, `maxLineLength`, `maxTableRows`). Exceeding a limit
/// returns `null`: the JS parser gives the canonical error.
#[napi]
pub fn parse_table_typed_native_limits(
    env: Env, input: Either<String, Buffer>,
    max_document_bytes: f64, max_line_length: f64, max_table_rows: f64,
) -> Result<JsUnknown> {
    let limits = dion_core::TypedLimits {
        max_document_bytes: limit_from_js(max_document_bytes),
        max_line_length: limit_from_js(max_line_length),
        max_table_rows: limit_from_js(max_table_rows),
    };
    match input {
        Either::A(text) => guard(|| _parse_table_typed_with(env, &text, &limits)),
        Either::B(buf) => {
            let text = std::str::from_utf8(buf.as_ref())
                .map_err(|e| Error::new(Status::InvalidArg, format!("Buffer is not valid UTF-8: {}", e)))?;
            guard(|| _parse_table_typed_with(env, text, &limits))
        }
    }
}

fn _parse_table_typed_impl(env: Env, input: &str) -> Result<JsUnknown> {
    _parse_table_typed_with(env, input, &dion_core::TypedLimits::default())
}

fn _parse_table_typed_with(env: Env, input: &str, limits: &dion_core::TypedLimits) -> Result<JsUnknown> {
    let Some(table) = dion_core::parse_table_typed_with_limits(input, limits)
        .map_err(|e| Error::new(Status::InvalidArg, e.to_string()))? else {
        return Ok(env.get_null()?.into_unknown());
    };

    let mut obj = env.create_object()?;
    obj.set("name", env.create_string(table.name)?)?;
    obj.set("rowCount", env.create_double(table.row_count as f64)?)?;

    let n = table.columns.len();
    let mut names = env.create_array_with_length(n)?;
    let mut types = env.create_array_with_length(n)?;
    let mut cols = env.create_array_with_length(n)?;
    let mut sym_buf = [0u8; 4];

    for (i, column) in table.data.into_iter().enumerate() {
        names.set_element(i as u32, env.create_string(table.columns[i])?)?;
        types.set_element(i as u32, env.create_string((table.symbols[i] as char).encode_utf8(&mut sym_buf))?)?;

        let mut col = env.create_object()?;
        match column {
            TypedColumn::Number { values, validity } => {
                col.set("kind", env.create_string("number")?)?;
                col.set("values", Float64Array::new(values))?;
                if let Some(v) = validity { col.set("validity", Uint8Array::new(v))?; }
            }
            TypedColumn::Bool { values, validity } => {
                col.set("kind", env.create_string("bool")?)?;
                col.set("values", Uint8Array::new(values))?;
                if let Some(v) = validity { col.set("validity", Uint8Array::new(v))?; }
            }
            TypedColumn::Dict { dict, codes } => {
                col.set("kind", env.create_string("dict")?)?;
                let mut d = env.create_array_with_length(dict.len())?;
                for (j, s) in dict.iter().enumerate() {
                    d.set_element(j as u32, env.create_string(s)?)?;
                }
                col.set("dict", d)?;
                col.set("codes", Uint32Array::new(codes))?;
            }
            TypedColumn::Text { text, offsets, validity } => {
                col.set("kind", env.create_string("text")?)?;
                col.set("text", env.create_string(&text)?)?;
                col.set("offsets", Uint32Array::new(offsets))?;
                if let Some(v) = validity { col.set("validity", Uint8Array::new(v))?; }
            }
        }
        cols.set_element(i as u32, col)?;
    }

    obj.set("columns", names)?;
    obj.set("types", types)?;
    obj.set("cols", cols)?;
    Ok(obj.into_unknown())
}

// ── Learned shapes (shape cache) ──────────────────────────────────────────────
//
// JS (src/shape-cache.js) learns the skeleton of repeated documents and
// registers it here. `match_shapes` checks the text against the candidate shapes
// and writes the values into buffers JS allocates once and reuses: one
// N-API call per document, no allocation per call.

use std::cell::RefCell;
use dion_core::shape::{match_shape, Shape};
use napi::bindgen_prelude::Int32Array;
use napi::{JsString, NapiRaw};

thread_local! {
    static SHAPES: RefCell<Vec<Option<Shape>>> = RefCell::new(Vec::new());
    static TEXT: RefCell<Vec<u16>> = RefCell::new(Vec::new());
}

#[napi]
pub fn register_shape(pattern: JsString, ends: Uint32Array, symbols: String, line_limits: Int32Array) -> Result<u32> {
    let utf16 = pattern.into_utf16()?;
    let raw = utf16.as_slice();
    let pattern: Vec<u16> = raw[..raw.len().saturating_sub(1)].to_vec(); // without the trailing NUL
    let symbols: Vec<u8> = symbols.into_bytes();
    let ends: Vec<u32> = ends.to_vec();
    let line_limits: Vec<i32> = line_limits.to_vec();
    let consistent = ends.len() == symbols.len() + 1
        && line_limits.len() == symbols.len()
        && ends.windows(2).all(|w| w[0] <= w[1])
        && ends.last().map_or(false, |&e| e as usize == pattern.len());
    if !consistent {
        return Err(Error::new(Status::InvalidArg, "Inconsistent shape".to_string()));
    }
    let shape = Shape { pattern, ends, symbols, line_limits };
    Ok(SHAPES.with(|cell| {
        let mut shapes = cell.borrow_mut();
        if let Some(i) = shapes.iter().position(Option::is_none) {
            shapes[i] = Some(shape);
            i as u32
        } else {
            shapes.push(Some(shape));
            (shapes.len() - 1) as u32
        }
    }))
}

#[napi]
pub fn release_shape(id: u32) {
    SHAPES.with(|cell| {
        if let Some(slot) = cell.borrow_mut().get_mut(id as usize) { *slot = None; }
    });
}

fn byte_range<T>(ptr: *const T, len: usize) -> (usize, usize) {
    let start = ptr as usize;
    (start, start.saturating_add(len.saturating_mul(std::mem::size_of::<T>())))
}

fn ranges_overlap(a: (usize, usize), b: (usize, usize)) -> bool {
    a.0 < a.1 && b.0 < b.1 && a.0 < b.1 && b.0 < a.1
}

/// Returns the index (in `ids`) of the first shape that matches `text`, or -1.
#[napi]
pub fn match_shapes(
    env: Env,
    text: JsString,
    ids: Uint32Array,
    mut kinds: Uint8Array,
    mut nums: Float64Array,
    mut offs: Uint32Array,
) -> Result<i32> {
    // Reject aliased TypedArray views over the same ArrayBuffer before creating
    // simultaneous `&mut` slices into `match_shape`.
    let r_ids = byte_range(ids.as_ptr(), ids.len());
    let r_kinds = byte_range(kinds.as_ptr(), kinds.len());
    let r_nums = byte_range(nums.as_ptr(), nums.len());
    let r_offs = byte_range(offs.as_ptr(), offs.len());
    if ranges_overlap(r_ids, r_kinds) || ranges_overlap(r_ids, r_nums) || ranges_overlap(r_ids, r_offs)
        || ranges_overlap(r_kinds, r_nums) || ranges_overlap(r_kinds, r_offs) || ranges_overlap(r_nums, r_offs)
    {
        return Err(Error::new(Status::InvalidArg, "match_shapes buffers must not overlap".to_string()));
    }
    let len = text.utf16_len()?;
    TEXT.with(|tcell| {
        let mut buf = tcell.borrow_mut();
        if buf.len() < len + 1 { buf.resize(len + 1, 0); }
        let mut written = 0usize;
        let status = unsafe {
            napi::sys::napi_get_value_string_utf16(env.raw(), text.raw(), buf.as_mut_ptr(), len + 1, &mut written)
        };
        if status != napi::sys::Status::napi_ok {
            return Err(Error::new(Status::InvalidArg, "Could not read the text".to_string()));
        }
        let text = &buf[..written];
        // A panic counts as no match (-1): the document goes to the JS parser.
        Ok(caught(|| SHAPES.with(|scell| {
            let shapes = scell.borrow();
            for (i, &id) in ids.iter().enumerate() {
                if let Some(Some(shape)) = shapes.get(id as usize) {
                    if match_shape(shape, text, &mut kinds, &mut nums, &mut offs) { return i as i32; }
                }
            }
            -1
        })).unwrap_or(-1))
    })
}

/// Test hook: panics inside the same guard the exports use, so the tests can
/// check that a panic reaches JS as a DEFER_TO_REFERENCE error and the process
/// keeps running.
#[napi]
pub fn panic_guard_self_test() -> Result<()> {
    guard(|| panic!("panic guard self-test"))
}
