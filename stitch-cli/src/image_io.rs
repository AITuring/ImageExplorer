use std::fs;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone)]
pub struct DecodedImage {
    pub width: u32,
    pub height: u32,
    /// Interleaved RGB16 samples (length = width * height * 3).
    pub rgb16: Vec<u16>,
}

/// Loads an image into interleaved 16-bit RGB:
/// 1. Native zero-dep PPM (`P6`, 8/16-bit)
/// 2. Native zero-dep TIFF (`II`/`MM`, Uncompressed `1`, LZW `5`, PackBits `32773`, Predictor `1`/`2`, 8/16-bit RGB/RGBA)
/// 3. On macOS, transparent fallback via `/usr/bin/sips` to uncompressed TIFF (supports ZIP-TIFF, PNG, JPEG, HEIF, and Apple RAW)
pub fn try_load_image(path: &Path) -> Result<DecodedImage, String> {
    if !path.is_file() {
        return Err(format!("File not found: {}", path.display()));
    }
    let data = fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    if data.starts_with(b"P6") {
        return decode_ppm_p6(&data);
    }
    if data.len() >= 8 && (&data[0..2] == b"II" || &data[0..2] == b"MM") {
        if let Ok(img) = decode_tiff(&data) {
            return Ok(img);
        }
    }
    try_load_via_macos_sips(path)
}

fn try_load_via_macos_sips(path: &Path) -> Result<DecodedImage, String> {
    if !Path::new("/usr/bin/sips").is_file() {
        return Err(format!(
            "Unsupported format for zero-dep reader (and /usr/bin/sips unavailable): {}",
            path.display()
        ));
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp_path = std::env::temp_dir().join(format!(
        "stitch_cli_sips_{}_{}.tif",
        std::process::id(),
        stamp
    ));

    let status = Command::new("/usr/bin/sips")
        .args(["-s", "format", "tiff", "-s", "formatOptions", "none"])
        .arg(path)
        .arg("--out")
        .arg(&tmp_path)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|e| format!("spawn sips: {e}"))?;

    if !status.success() {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("sips failed converting {}", path.display()));
    }

    let bytes = fs::read(&tmp_path).map_err(|e| format!("read sips temp tiff: {e}"));
    let _ = fs::remove_file(&tmp_path);
    decode_tiff(&bytes?)
}

fn decode_ppm_p6(data: &[u8]) -> Result<DecodedImage, String> {
    let mut tokens: Vec<&[u8]> = Vec::with_capacity(4);
    let mut i = 0;
    while i < data.len() && tokens.len() < 4 {
        while i < data.len() && data[i].is_ascii_whitespace() {
            i += 1;
        }
        if i < data.len() && data[i] == b'#' {
            while i < data.len() && data[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        let start = i;
        while i < data.len() && !data[i].is_ascii_whitespace() {
            i += 1;
        }
        if i > start {
            tokens.push(&data[start..i]);
        }
    }
    if tokens.len() < 4 || tokens[0] != b"P6" {
        return Err("Invalid PPM P6 header".to_string());
    }
    if i < data.len() && data[i].is_ascii_whitespace() {
        i += 1;
    }

    let width: u32 = std::str::from_utf8(tokens[1])
        .map_err(|_| "Invalid PPM width")?
        .parse()
        .map_err(|_| "Invalid PPM width")?;
    let height: u32 = std::str::from_utf8(tokens[2])
        .map_err(|_| "Invalid PPM height")?
        .parse()
        .map_err(|_| "Invalid PPM height")?;
    let maxval: u32 = std::str::from_utf8(tokens[3])
        .map_err(|_| "Invalid PPM maxval")?
        .parse()
        .map_err(|_| "Invalid PPM maxval")?;

    let payload = &data[i..];
    let samples = (width as usize) * (height as usize) * 3;
    let mut rgb16 = Vec::with_capacity(samples);

    if maxval <= 255 {
        if payload.len() < samples {
            return Err("Truncated 8-bit PPM payload".to_string());
        }
        for &b in &payload[..samples] {
            rgb16.push((b as u16) * 257);
        }
    } else {
        if payload.len() < samples * 2 {
            return Err("Truncated 16-bit PPM payload".to_string());
        }
        for chunk in payload[..samples * 2].chunks_exact(2) {
            rgb16.push(u16::from_be_bytes([chunk[0], chunk[1]]));
        }
    }

    Ok(DecodedImage {
        width,
        height,
        rgb16,
    })
}

fn read_u16_endian(data: &[u8], off: usize, le: bool) -> Result<u16, String> {
    let bytes = data
        .get(off..off + 2)
        .ok_or_else(|| "TIFF truncated u16".to_string())?;
    Ok(if le {
        u16::from_le_bytes([bytes[0], bytes[1]])
    } else {
        u16::from_be_bytes([bytes[0], bytes[1]])
    })
}

fn read_u32_endian(data: &[u8], off: usize, le: bool) -> Result<u32, String> {
    let bytes = data
        .get(off..off + 4)
        .ok_or_else(|| "TIFF truncated u32".to_string())?;
    Ok(if le {
        u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
    } else {
        u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
    })
}

fn read_ifd_values_u32(
    data: &[u8],
    field_type: u16,
    count: u32,
    val_off: usize,
    le: bool,
) -> Result<Vec<u32>, String> {
    let elem_size = match field_type {
        3 => 2usize,
        4 => 4usize,
        _ => return Err(format!("Unsupported TIFF tag type {field_type}")),
    };
    let total_bytes = (count as usize) * elem_size;
    let base = if total_bytes <= 4 {
        val_off
    } else {
        read_u32_endian(data, val_off, le)? as usize
    };
    let mut out = Vec::with_capacity(count as usize);
    for idx in 0..(count as usize) {
        let pos = base + idx * elem_size;
        let v = if elem_size == 2 {
            read_u16_endian(data, pos, le)? as u32
        } else {
            read_u32_endian(data, pos, le)?
        };
        out.push(v);
    }
    Ok(out)
}

/// Decodes TIFF PackBits (compression = 32773) strip payload.
fn decode_packbits_strip(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len() * 2);
    let mut i = 0;
    while i < input.len() {
        let header = input[i] as i8;
        i += 1;
        if header >= 0 {
            let count = (header as usize) + 1;
            let end = (i + count).min(input.len());
            out.extend_from_slice(&input[i..end]);
            i = end;
        } else if header != -128 {
            if i >= input.len() {
                break;
            }
            let count = (1 - (header as i32)) as usize;
            let byte = input[i];
            i += 1;
            out.resize(out.len() + count, byte);
        }
    }
    out
}

/// Decodes TIFF MSB-first LZW (compression = 5) strip payload.
pub fn decode_tiff_lzw_strip(input: &[u8]) -> Result<Vec<u8>, String> {
    const CLEAR_CODE: u16 = 256;
    const EOI_CODE: u16 = 257;

    let mut out = Vec::with_capacity(input.len() * 2);
    let mut table: Vec<Vec<u8>> = (0..=255u8).map(|b| vec![b]).collect();
    table.push(Vec::new()); // 256
    table.push(Vec::new()); // 257

    let mut code_size: usize = 9;
    let mut bit_pos: usize = 0;
    let total_bits = input.len() * 8;

    let read_code = |bit_pos: &mut usize, width: usize| -> Option<u16> {
        if *bit_pos + width > total_bits {
            return None;
        }
        let mut val: u32 = 0;
        for _ in 0..width {
            let byte = input[*bit_pos / 8];
            let bit = (byte >> (7 - (*bit_pos % 8))) & 1;
            val = (val << 1) | (bit as u32);
            *bit_pos += 1;
        }
        Some(val as u16)
    };

    let mut prev: Option<Vec<u8>> = None;

    while let Some(code) = read_code(&mut bit_pos, code_size) {
        if code == EOI_CODE {
            break;
        }
        if code == CLEAR_CODE {
            table.truncate(258);
            code_size = 9;
            prev = None;
            continue;
        }

        let entry = if (code as usize) < table.len() {
            table[code as usize].clone()
        } else if (code as usize) == table.len() {
            let Some(ref p) = prev else {
                return Err("Invalid TIFF LZW stream: missing previous code".to_string());
            };
            let mut next = p.clone();
            next.push(p[0]);
            next
        } else {
            return Err(format!("Invalid TIFF LZW code {code}"));
        };

        out.extend_from_slice(&entry);

        if let Some(ref p) = prev {
            if table.len() < 4096 {
                let mut combined = p.clone();
                combined.push(entry[0]);
                table.push(combined);
                // TIFF LZW bumps code width one code early (at 511, 1023, 2047).
                match table.len() {
                    511 => code_size = 10,
                    1023 => code_size = 11,
                    2047 => code_size = 12,
                    _ => {}
                }
            }
        }
        prev = Some(entry);
    }

    Ok(out)
}

fn undo_horizontal_predictor(
    raw: &mut [u8],
    width: usize,
    height: usize,
    spp: usize,
    bps: u32,
    le: bool,
) {
    if bps == 8 {
        let row_bytes = width * spp;
        for y in 0..height {
            let row = &mut raw[y * row_bytes..(y + 1) * row_bytes];
            for i in spp..row_bytes {
                row[i] = row[i].wrapping_add(row[i - spp]);
            }
        }
    } else if bps == 16 {
        let row_samples = width * spp;
        let row_bytes = row_samples * 2;
        for y in 0..height {
            let row = &mut raw[y * row_bytes..(y + 1) * row_bytes];
            for s in spp..row_samples {
                let prev_off = (s - spp) * 2;
                let cur_off = s * 2;
                let prev = if le {
                    u16::from_le_bytes([row[prev_off], row[prev_off + 1]])
                } else {
                    u16::from_be_bytes([row[prev_off], row[prev_off + 1]])
                };
                let cur = if le {
                    u16::from_le_bytes([row[cur_off], row[cur_off + 1]])
                } else {
                    u16::from_be_bytes([row[cur_off], row[cur_off + 1]])
                };
                let sum = cur.wrapping_add(prev);
                let bytes = if le {
                    sum.to_le_bytes()
                } else {
                    sum.to_be_bytes()
                };
                row[cur_off] = bytes[0];
                row[cur_off + 1] = bytes[1];
            }
        }
    }
}

fn decode_tiff(data: &[u8]) -> Result<DecodedImage, String> {
    let le = match &data[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return Err("Invalid TIFF byte order".to_string()),
    };
    let magic = read_u16_endian(data, 2, le)?;
    if magic != 42 {
        return Err(format!("Unsupported TIFF magic {magic}"));
    }
    let ifd_off = read_u32_endian(data, 4, le)? as usize;
    let entry_count = read_u16_endian(data, ifd_off, le)? as usize;

    let mut width = 0u32;
    let mut height = 0u32;
    let mut bits_per_sample: Vec<u32> = Vec::new();
    let mut compression = 1u32;
    let mut samples_per_pixel = 3u32;
    let mut strip_offsets: Vec<u32> = Vec::new();
    let mut strip_byte_counts: Vec<u32> = Vec::new();
    let mut planar_config = 1u32;
    let mut predictor = 1u32;

    for i in 0..entry_count {
        let pos = ifd_off + 2 + i * 12;
        let tag = read_u16_endian(data, pos, le)?;
        let ftype = read_u16_endian(data, pos + 2, le)?;
        let count = read_u32_endian(data, pos + 4, le)?;
        let val_off = pos + 8;

        match tag {
            256 => width = read_ifd_values_u32(data, ftype, count, val_off, le)?[0],
            257 => height = read_ifd_values_u32(data, ftype, count, val_off, le)?[0],
            258 => bits_per_sample = read_ifd_values_u32(data, ftype, count, val_off, le)?,
            259 => compression = read_ifd_values_u32(data, ftype, count, val_off, le)?[0],
            273 => strip_offsets = read_ifd_values_u32(data, ftype, count, val_off, le)?,
            277 => samples_per_pixel = read_ifd_values_u32(data, ftype, count, val_off, le)?[0],
            279 => strip_byte_counts = read_ifd_values_u32(data, ftype, count, val_off, le)?,
            284 => planar_config = read_ifd_values_u32(data, ftype, count, val_off, le)?[0],
            317 => predictor = read_ifd_values_u32(data, ftype, count, val_off, le)?[0],
            _ => {}
        }
    }

    if planar_config != 1 {
        return Err("Only chunky TIFF planar configuration is supported".to_string());
    }
    if samples_per_pixel < 3 {
        return Err(format!("Expected RGB TIFF, got spp={samples_per_pixel}"));
    }
    let bps = bits_per_sample.first().copied().unwrap_or(8);
    if bps != 8 && bps != 16 {
        return Err(format!("Unsupported TIFF bit depth: {bps}"));
    }
    if width == 0 || height == 0 || strip_offsets.is_empty() {
        return Err("Incomplete TIFF dimensions or strip offsets".to_string());
    }

    let mut raw = Vec::new();
    for (idx, &offset) in strip_offsets.iter().enumerate() {
        let len = strip_byte_counts
            .get(idx)
            .copied()
            .unwrap_or_else(|| data.len().saturating_sub(offset as usize) as u32)
            as usize;
        let start = offset as usize;
        let end = start.saturating_add(len).min(data.len());
        let slice = &data[start..end];
        match compression {
            1 => raw.extend_from_slice(slice),
            5 => raw.extend_from_slice(&decode_tiff_lzw_strip(slice)?),
            32773 => raw.extend_from_slice(&decode_packbits_strip(slice)),
            other => return Err(format!("TIFF compression {other} requires sips fallback")),
        }
    }

    let pixel_count = (width as usize) * (height as usize);
    let spp = samples_per_pixel as usize;
    let expected_bytes = pixel_count * spp * (bps as usize / 8);
    if raw.len() < expected_bytes {
        return Err("Truncated TIFF pixel data".to_string());
    }
    if predictor == 2 {
        undo_horizontal_predictor(
            &mut raw[..expected_bytes],
            width as usize,
            height as usize,
            spp,
            bps,
            le,
        );
    }

    let mut rgb16 = Vec::with_capacity(pixel_count * 3);
    if bps == 8 {
        for p in 0..pixel_count {
            let o = p * spp;
            rgb16.push((raw[o] as u16) * 257);
            rgb16.push((raw[o + 1] as u16) * 257);
            rgb16.push((raw[o + 2] as u16) * 257);
        }
    } else {
        for p in 0..pixel_count {
            let o = p * spp * 2;
            rgb16.push(read_u16_endian(&raw, o, le)?);
            rgb16.push(read_u16_endian(&raw, o + 2, le)?);
            rgb16.push(read_u16_endian(&raw, o + 4, le)?);
        }
    }

    Ok(DecodedImage {
        width,
        height,
        rgb16,
    })
}

/// Generates a deterministic 256x256 RGB16 synthetic preview frame for CLI smoke tests.
pub fn make_synthetic_frame(frame_idx: usize, width: u32, height: u32) -> DecodedImage {
    let mut rgb16 = vec![0u16; (width as usize) * (height as usize) * 3];
    let base_r = ((frame_idx * 17000 + 18000) % 65535) as u16;
    let base_g = ((frame_idx * 11000 + 28000) % 65535) as u16;
    let base_b = ((frame_idx * 7000 + 38000) % 65535) as u16;

    for y in 0..height {
        for x in 0..width {
            let offset = ((y * width + x) * 3) as usize;
            let grad = ((x * 180) as u16).min(30000);
            rgb16[offset] = base_r.saturating_add(grad / 2);
            rgb16[offset + 1] = base_g.saturating_add(((y * 120) as u16).min(20000));
            rgb16[offset + 2] = base_b;
        }
    }
    DecodedImage {
        width,
        height,
        rgb16,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_ppm_p6_8bit() {
        let mut data = b"P6\n2 2\n255\n".to_vec();
        data.extend_from_slice(&[255, 0, 0, 0, 255, 0, 0, 0, 255, 128, 128, 128]);
        let img = decode_ppm_p6(&data).expect("decode ppm");
        assert_eq!(img.width, 2);
        assert_eq!(img.height, 2);
        assert_eq!(img.rgb16[0], 65535);
    }

    #[test]
    fn decodes_tiff_lzw_strip_basic_sequence() {
        // Minimal MSB-first 9-bit LZW stream: CLEAR(256), 'A'(65), 'B'(66), 'A'(65), EOI(257)
        let codes: [u16; 5] = [256, 65, 66, 65, 257];
        let mut bits: Vec<u8> = Vec::new();
        let mut acc: u32 = 0;
        let mut count: usize = 0;
        for code in codes {
            acc = (acc << 9) | (code as u32);
            count += 9;
            while count >= 8 {
                count -= 8;
                bits.push(((acc >> count) & 0xff) as u8);
            }
        }
        if count > 0 {
            bits.push(((acc << (8 - count)) & 0xff) as u8);
        }
        let decoded = decode_tiff_lzw_strip(&bits).expect("decode lzw");
        assert_eq!(decoded, b"ABA");
    }
}
