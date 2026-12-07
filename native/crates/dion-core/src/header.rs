//! DION Fast Header Reader (6-byte base + TLV extensions)

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FastHeader {
    pub version: u8,
    pub profile: u8,
    pub flags: u8,
    pub col_count: u8,
    pub ext_len: u8,
    pub payload_len: Option<u32>,
    pub schema_id: Option<u32>,
    pub row_count: Option<u32>,
    pub checksum: Option<u32>,
}

pub const FAST_HEADER_SIZE: usize = 6;
pub const MAGIC_V2: &[u8; 2] = b"DX";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HeaderError {
    InvalidMagic,
    BufferTooShort,
    InvalidTlv,
}

impl std::fmt::Display for HeaderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HeaderError::InvalidMagic => write!(f, "Invalid DXB magic bytes (expected 'DX')"),
            HeaderError::BufferTooShort => write!(f, "Buffer is too short for Fast Header"),
            HeaderError::InvalidTlv => write!(f, "Invalid TLV extension section"),
        }
    }
}

impl std::error::Error for HeaderError {}

pub fn parse_fast_header(buf: &[u8]) -> Result<(FastHeader, usize), HeaderError> {
    if buf.len() < FAST_HEADER_SIZE {
        return Err(HeaderError::BufferTooShort);
    }

    if &buf[0..2] != MAGIC_V2 {
        return Err(HeaderError::InvalidMagic);
    }

    let version_profile = buf[2];
    let version = (version_profile >> 4) & 0x0F;
    let profile = version_profile & 0x0F;
    let flags = buf[3];
    let col_count = buf[4];
    let ext_len = buf[5];

    let mut payload_len = None;
    let mut schema_id = None;
    let mut row_count = None;
    let mut checksum = None;

    let mut offset = FAST_HEADER_SIZE;
    let tlv_end = offset + ext_len as usize;

    if buf.len() < tlv_end {
        return Err(HeaderError::BufferTooShort);
    }

    while offset < tlv_end {
        if offset + 2 > tlv_end {
            return Err(HeaderError::InvalidTlv);
        }
        let tag = buf[offset];
        let len = buf[offset + 1] as usize;
        offset += 2;

        if offset + len > tlv_end {
            return Err(HeaderError::InvalidTlv);
        }

        match tag {
            0x01 if len == 4 => {
                payload_len = Some(u32::from_le_bytes(buf[offset..offset + 4].try_into().unwrap()));
            }
            0x02 if len == 4 => {
                schema_id = Some(u32::from_le_bytes(buf[offset..offset + 4].try_into().unwrap()));
            }
            0x03 if len == 4 => {
                row_count = Some(u32::from_le_bytes(buf[offset..offset + 4].try_into().unwrap()));
            }
            0x04 if len == 4 => {
                checksum = Some(u32::from_le_bytes(buf[offset..offset + 4].try_into().unwrap()));
            }
            _ => {}
        }
        offset += len;
    }

    Ok((
        FastHeader {
            version,
            profile,
            flags,
            col_count,
            ext_len,
            payload_len,
            schema_id,
            row_count,
            checksum,
        },
        tlv_end,
    ))
}
