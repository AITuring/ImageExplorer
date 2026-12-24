use std::fs;
use std::path::Path;

#[derive(Debug, Clone)]
pub struct DecodedImage {
    pub width: u32,
    pub height: u32,
    /// Interleaved RGB16 samples (length = width * height * 3).
    pub rgb16: Vec<u16>,
}

/// Attempts to decode an image file using zero-dependency readers:
/// - Binary PPM (`P6`, 8-bit or 16-bit maxval)
/// - Uncompressed TIFF (little-endian `II` or big-endian `MM`, RGB 8-bit or 16-bit)
pub fn try_load_image(path: &Path) -> Result<DecodedImage, String> {
    let data = fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    if data.starts_with(b"P6") {
        return decode_ppm_p6(&data);
    }
    if data.len() >= 8 && (&data[0..2] == b"II" || &data[0..2] == b"MM") {
        return decode_uncompressed_tiff(&data);
    }
    Err(format!(
        "Unsupported format for zero-dep reader: {}",
        path.display()
    ))
}

fn decode_ppm_p6(data: &[u8]) -> Result<DecodedImage, String> {
    let mut tokens: Vec<&[u8]> = Vec::with_capacity(4);
    let mut i = 0;
    while i < data.len() && tokens.len() < 4 {
        // Skip whitespace and comments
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
    // Skip exactly one whitespace byte before raw pixel payload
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
        3 => 2usize, // SHORT
        4 => 4usize, // LONG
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

fn decode_uncompressed_tiff(data: &[u8]) -> Result<DecodedImage, String> {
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
            _ => {}
        }
    }

    if compression != 1 {
        return Err(format!(
            "TIFF compression {compression} not yet supported in zero-dep reader"
        ));
    }
    if planar_config != 1 {
        return Err(
            "Only chunky TIFF planar configuration is supported in zero-dep reader".to_string(),
        );
    }
    if samples_per_pixel < 3 {
        return Err(format!(
            "Expected RGB TIFF (samples_per_pixel >= 3), got {samples_per_pixel}"
        ));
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
        raw.extend_from_slice(&data[start..end]);
    }

    let pixel_count = (width as usize) * (height as usize);
    let spp = samples_per_pixel as usize;
    let mut rgb16 = Vec::with_capacity(pixel_count * 3);

    if bps == 8 {
        if raw.len() < pixel_count * spp {
            return Err("Truncated 8-bit TIFF pixel data".to_string());
        }
        for p in 0..pixel_count {
            let o = p * spp;
            rgb16.push((raw[o] as u16) * 257);
            rgb16.push((raw[o + 1] as u16) * 257);
            rgb16.push((raw[o + 2] as u16) * 257);
        }
    } else {
        if raw.len() < pixel_count * spp * 2 {
            return Err("Truncated 16-bit TIFF pixel data".to_string());
        }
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
        assert_eq!(img.rgb16[4], 65535);
        assert_eq!(img.rgb16[8], 65535);
    }
}
