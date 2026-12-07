pub mod error;
pub mod scanner;
pub mod value;
pub mod parser;
pub mod canonical;
pub mod header;
pub mod table;
pub mod typed_table;
pub mod shape;

pub use error::ParseError;
pub use header::{parse_fast_header, FastHeader, FAST_HEADER_SIZE};
pub use table::{parse_table_columnar, ColumnDef, ColumnarTable};
pub use parser::{parse_document, validate_document};
pub use typed_table::{parse_table_typed, parse_table_typed_with_limits, TypedColumn, TypedLimits, TypedTable, NULL_CODE};
pub use canonical::stringify;

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::fs;
    use std::path::PathBuf;

    fn read_header_fixture(name: &str) -> (Vec<u8>, HashMap<String, String>) {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../conformance/dxb/headers")
            .join(name);
        let text = fs::read_to_string(path).expect("the DXB fixture must exist");
        let mut values = HashMap::new();

        for line in text.lines() {
            if line.is_empty() || line.starts_with('#') { continue; }
            if let Some((key, value)) = line.split_once('=') {
                values.insert(key.to_string(), value.to_string());
            }
        }

        let bytes = values["bytes"]
            .split_whitespace()
            .map(|part| u8::from_str_radix(part, 16).expect("valid hex"))
            .collect();
        (bytes, values)
    }

    #[test]
    fn test_fast_header_parsing() {
        let (buf, fixture) = read_header_fixture("all-tlvs.dxbh");

        let (hdr, read_bytes) = parse_fast_header(&buf).unwrap();
        assert_eq!(hdr.version, fixture["version"].parse::<u8>().unwrap());
        assert_eq!(hdr.profile, fixture["profile"].parse::<u8>().unwrap());
        assert_eq!(hdr.col_count, fixture["colCount"].parse::<u8>().unwrap());
        assert_eq!(hdr.ext_len, fixture["extLen"].parse::<u8>().unwrap());
        assert_eq!(hdr.payload_len, Some(fixture["payloadLen"].parse::<u32>().unwrap()));
        assert_eq!(hdr.schema_id, Some(fixture["schemaId"].parse::<u32>().unwrap()));
        assert_eq!(hdr.row_count, Some(fixture["rowCount"].parse::<u32>().unwrap()));
        assert_eq!(hdr.checksum, Some(fixture["checksum"].parse::<u32>().unwrap()));
        assert_eq!(read_bytes, fixture["bytesRead"].parse::<usize>().unwrap());
    }

    #[test]
    fn test_fast_header_minimal_fixture() {
        let (buf, fixture) = read_header_fixture("minimal.dxbh");
        let (hdr, read_bytes) = parse_fast_header(&buf).unwrap();
        assert_eq!(hdr.version, fixture["version"].parse::<u8>().unwrap());
        assert_eq!(hdr.profile, fixture["profile"].parse::<u8>().unwrap());
        assert_eq!(hdr.flags, fixture["flags"].parse::<u8>().unwrap());
        assert_eq!(hdr.col_count, fixture["colCount"].parse::<u8>().unwrap());
        assert_eq!(read_bytes, fixture["bytesRead"].parse::<usize>().unwrap());
    }

    #[test]
    fn test_fast_header_unknown_tlv_fixture() {
        let (buf, fixture) = read_header_fixture("unknown-tlv.dxbh");
        let (hdr, read_bytes) = parse_fast_header(&buf).unwrap();
        assert_eq!(hdr.col_count, fixture["colCount"].parse::<u8>().unwrap());
        assert_eq!(read_bytes, fixture["bytesRead"].parse::<usize>().unwrap());
        assert_eq!(hdr.payload_len, None);
    }

    #[test]
    fn test_fast_header_truncated_tlv_fixture() {
        let (buf, _) = read_header_fixture("truncated-tlv.dxbh");
        assert_eq!(parse_fast_header(&buf), Err(header::HeaderError::BufferTooShort));
    }

    #[test]
    fn test_table_columnar_parsing() {
        let input = "@Table[users] $name | #age | ?active\nMaria | 28 | 1\nJoão | 35 | 0\n";
        let table = parse_table_columnar(input).unwrap();
        assert_eq!(table.name, "users");
        assert_eq!(table.row_count, 2);
        assert_eq!(table.columns.len(), 3);
        assert_eq!(table.data[0], vec!["Maria", "João"]);
        assert_eq!(table.data[1], vec!["28", "35"]);
        assert_eq!(table.data[2], vec!["1", "0"]);
    }

    #[test]
    fn test_parse_document_struct() {
        let input = "@Struct[cfg]\n$host = localhost\n#port = 8080\n";
        let doc = parse_document(input).unwrap();
        assert_eq!(doc.data.len(), 1);
        assert_eq!(doc.data[0].0, "cfg");
    }

    #[test]
    fn test_validate_document() {
        assert!(validate_document("@Struct[x]\n$k = v\n").is_ok());
    }
}
