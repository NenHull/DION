//! DION Table Columnar Parser
//!
//! Walks the text byte by byte, with no `str::lines()` or `split('|')` on the hot
//! path. Each cell stays a slice of the input until the binding converts it.
//!
//! Delimiters (`\n`, `|`) are found with `memchr` (SIMD) instead of byte loops.
//! Column data is a `Vec<Vec<&str>>` indexed by the column's position in the
//! schema, so no cell needs a string hash on the hot path.

#[derive(Debug, Clone)]
pub struct ColumnDef<'a> {
    pub name: &'a str,
    pub symbol: char,
}

#[derive(Debug, Clone)]
pub struct ColumnarTable<'a> {
    pub name: &'a str,
    pub columns: Vec<ColumnDef<'a>>,
    pub row_count: usize,
    /// One entry per column, at the same position as in `columns`: accessed by
    /// index, with no string hashing per cell.
    pub data: Vec<Vec<&'a str>>,
}

#[inline]
fn trim_spaces(bytes: &[u8]) -> &[u8] {
    let mut start = 0;
    let mut end = bytes.len();
    while start < end && bytes[start] == b' ' { start += 1; }
    while end > start && bytes[end - 1] == b' ' { end -= 1; }
    &bytes[start..end]
}

/// Returns the next line without CR/LF and moves the byte cursor past it.
#[inline]
fn next_line<'a>(src: &'a [u8], cursor: &mut usize) -> Option<&'a [u8]> {
    if *cursor >= src.len() { return None; }
    let start = *cursor;
    *cursor = match memchr::memchr(b'\n', &src[start..]) {
        Some(offset) => start + offset,
        None => src.len(),
    };
    let mut end = *cursor;
    if end > start && src[end - 1] == b'\r' { end -= 1; }
    if *cursor < src.len() { *cursor += 1; }
    Some(&src[start..end])
}

fn as_str<'a>(bytes: &'a [u8], context: &str) -> Result<&'a str, String> {
    std::str::from_utf8(bytes).map_err(|_| format!("invalid UTF-8 in {}", context))
}

fn parse_schema<'a>(schema: &'a [u8]) -> Result<(Vec<ColumnDef<'a>>, Vec<Vec<&'a str>>), String> {
    let mut columns = Vec::new();
    let mut start = 0;

    loop {
        let end = match memchr::memchr(b'|', &schema[start..]) {
            Some(offset) => start + offset,
            None => schema.len(),
        };
        let cell = trim_spaces(&schema[start..end]);
        if !cell.is_empty() {
            // A `+name(...)` column (decision 3.7): the JS parser gives the canonical error.
            if cell[0] == b'+' {
                return Err("DEFER_TO_REFERENCE: nested header".to_string());
            }
            let symbol = cell[0] as char;
            let name = as_str(trim_spaces(&cell[1..]), "column name")?;
            // A `$tags[]` list column (decision 3.8): the JS parser reads it.
            if name.ends_with("[]") {
                return Err("DEFER_TO_REFERENCE: list column".to_string());
            }
            if name.is_empty() {
                return Err("Empty column definition".to_string());
            }
            columns.push(ColumnDef { name, symbol });
        }
        if end >= schema.len() { break; }
        start = end + 1;
    }

    let data = vec![Vec::new(); columns.len()];
    Ok((columns, data))
}

fn append_row<'a>(
    line: &'a [u8],
    columns: &[ColumnDef<'a>],
    data: &mut [Vec<&'a str>],
    row_number: usize,
) -> Result<(), String> {
    let mut cell_index = 0;
    let mut start = 0;

    loop {
        let end = crate::scanner::find_cell_end(line, start);
        let cell = trim_spaces(&line[start..end]);

        if cell_index < columns.len() {
            let value = as_str(cell, "table cell")?;
            data[cell_index].push(value);
        }
        cell_index += 1;

        if end >= line.len() { break; }
        start = end + 1;
    }

    if cell_index < columns.len() {
        return Err(format!(
            "Row {} has {} cells, expected {}",
            row_number,
            cell_index,
            columns.len()
        ));
    }
    Ok(())
}

/// Parses a text `@Table` payload into columns of zero-copy slices.
pub fn parse_table_columnar<'a>(input: &'a str) -> Result<ColumnarTable<'a>, String> {
    let src = input.as_bytes();
    let mut cursor = 0;

    let header = loop {
        let line = next_line(src, &mut cursor).ok_or_else(|| "Empty table payload".to_string())?;
        let line = trim_spaces(line);
        if line.is_empty() || line.starts_with(b"//") { continue; }
        break line;
    };

    if !header.starts_with(b"@Table[") {
        return Err("Expected @Table[name]".to_string());
    }
    let bracket_end = header.iter()
        .position(|byte| *byte == b']')
        .ok_or_else(|| "Missing closing ] in @Table".to_string())?;
    let table_name = as_str(&header[7..bracket_end], "table name")?;
    let schema = trim_spaces(&header[bracket_end + 1..]);
    let (columns, mut data) = parse_schema(schema)?;

    let mut row_count = 0;
    while let Some(line) = next_line(src, &mut cursor) {
        let line = trim_spaces(line);
        if line.is_empty() || line.starts_with(b"//") { continue; }
        if line.starts_with(b"@") { break; }

        if !columns.is_empty() {
            append_row(line, &columns, &mut data, row_count + 1)?;
        }
        row_count += 1;
    }

    Ok(ColumnarTable { name: table_name, columns, row_count, data })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_table_columnar_basic() {
        let input = "@Table[users] $name | #age | ?active\nMaria | 28 | 1\nJoao | 35 | 0\n";
        let table = parse_table_columnar(input).unwrap();
        assert_eq!(table.name, "users");
        assert_eq!(table.columns.len(), 3);
        assert_eq!(table.row_count, 2);
        assert_eq!(table.data[0], vec!["Maria", "Joao"]);
        assert_eq!(table.data[1], vec!["28", "35"]);
        assert_eq!(table.data[2], vec!["1", "0"]);
    }

    #[test]
    fn test_parse_table_columnar_too_few_cells() {
        // A row with fewer cells than declared columns must be rejected.
        let input = "@Table[users] $name | #age | ?active\nMaria | 28\n";
        let err = parse_table_columnar(input).unwrap_err();
        assert!(err.contains("expected 3"));
    }
}
