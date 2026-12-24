use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// Adobe Photoshop PSD/PSB maximum dimension threshold before switching from PSD (v1) to PSB (v2).
pub const PSD_MAX_DIMENSION: u32 = 30_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PsdFormat {
    Psd,
    Psb,
}

impl PsdFormat {
    pub fn resolve(requested: &str, width: u32, height: u32) -> Self {
        match requested {
            "psb" => Self::Psb,
            "psd" => Self::Psd,
            _ => {
                if width > PSD_MAX_DIMENSION || height > PSD_MAX_DIMENSION {
                    Self::Psb
                } else {
                    Self::Psd
                }
            }
        }
    }

    pub fn version(self) -> u16 {
        match self {
            Self::Psd => 1,
            Self::Psb => 2,
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Psd => "psd",
            Self::Psb => "psb",
        }
    }
}

/// Adjusts the output path extension to match the resolved PSD/PSB format when auto-psd is active.
pub fn resolve_output_path(path: &Path, format: PsdFormat, auto_format: bool) -> PathBuf {
    if !auto_format {
        return path.to_path_buf();
    }
    path.with_extension(format.extension())
}

#[derive(Debug, Clone)]
pub struct LayerFrame {
    pub name: String,
    pub top: i32,
    pub left: i32,
    pub width: u32,
    pub height: u32,
    /// Interleaved RGB pixels (length = width * height * 3), normalized to 16-bit samples.
    pub rgb16: Vec<u16>,
}

fn write_u16_be<W: Write>(w: &mut W, v: u16) -> io::Result<()> {
    w.write_all(&v.to_be_bytes())
}

fn write_u32_be<W: Write>(w: &mut W, v: u32) -> io::Result<()> {
    w.write_all(&v.to_be_bytes())
}

fn write_u64_be<W: Write>(w: &mut W, v: u64) -> io::Result<()> {
    w.write_all(&v.to_be_bytes())
}

fn write_pascal_string_padded(buf: &mut Vec<u8>, name: &str, pad_to: usize) {
    let bytes = name.as_bytes();
    let len = bytes.len().min(255);
    buf.push(len as u8);
    buf.extend_from_slice(&bytes[..len]);
    let written = 1 + len;
    let rem = written % pad_to;
    if rem != 0 {
        buf.resize(buf.len() + (pad_to - rem), 0);
    }
}

fn encode_channel_raw_16(samples: &[u16]) -> Vec<u8> {
    let mut out = Vec::with_capacity(2 + samples.len() * 2);
    // Compression = 0 (Raw uncompressed; PackBits/ZIP can be swapped in Phase 3.1b).
    out.extend_from_slice(&0u16.to_be_bytes());
    for &sample in samples {
        out.extend_from_slice(&sample.to_be_bytes());
    }
    out
}

fn encode_channel_raw_8(samples: &[u16]) -> Vec<u8> {
    let mut out = Vec::with_capacity(2 + samples.len());
    out.extend_from_slice(&0u16.to_be_bytes());
    for &sample in samples {
        out.push((sample >> 8) as u8);
    }
    out
}

/// Writes a valid binary Adobe Photoshop PSD (v1) or PSB (v2) file containing:
/// 1. `8BPS` header
/// 2. Empty Color Mode Data
/// 3. Empty Image Resources (ICC Profile resource block hook)
/// 4. Layer and Mask Information (one RGB layer per aligned frame)
/// 5. Composite `Image Data` preview segment (ensures instant ImageExplorer/QLPreviewPanel preview)
pub fn write_multilayer_psd<W: Write>(
    writer: &mut W,
    canvas_width: u32,
    canvas_height: u32,
    bit_depth: u8,
    format: PsdFormat,
    layers: &[LayerFrame],
    composite_rgb16: &[u16],
) -> io::Result<()> {
    let depth = if bit_depth == 8 { 8u16 } else { 16u16 };
    let is_psb = format == PsdFormat::Psb;

    // 1. File Header (26 bytes)
    writer.write_all(b"8BPS")?;
    write_u16_be(writer, format.version())?;
    writer.write_all(&[0u8; 6])?; // Reserved
    write_u16_be(writer, 3)?; // Channels: RGB
    write_u32_be(writer, canvas_height)?;
    write_u32_be(writer, canvas_width)?;
    write_u16_be(writer, depth)?;
    write_u16_be(writer, 3)?; // Color mode: RGB

    // 2. Color Mode Data Section
    write_u32_be(writer, 0)?;

    // 3. Image Resources Section (ICC Profile block can be embedded here as Resource ID 1039)
    write_u32_be(writer, 0)?;

    // 4. Layer and Mask Information Section
    let mut layer_info = Vec::new();
    let layer_count = layers.len() as i16;
    write_i16_be_vec(&mut layer_info, layer_count);

    let mut channel_payloads: Vec<Vec<Vec<u8>>> = Vec::with_capacity(layers.len());

    for layer in layers {
        let pixel_count = (layer.width as usize) * (layer.height as usize);
        let mut r = Vec::with_capacity(pixel_count);
        let mut g = Vec::with_capacity(pixel_count);
        let mut b = Vec::with_capacity(pixel_count);
        for chunk in layer.rgb16.chunks_exact(3) {
            r.push(chunk[0]);
            g.push(chunk[1]);
            b.push(chunk[2]);
        }

        let channels = if depth == 8 {
            vec![
                encode_channel_raw_8(&r),
                encode_channel_raw_8(&g),
                encode_channel_raw_8(&b),
            ]
        } else {
            vec![
                encode_channel_raw_16(&r),
                encode_channel_raw_16(&g),
                encode_channel_raw_16(&b),
            ]
        };

        let bottom = layer.top + layer.height as i32;
        let right = layer.left + layer.width as i32;

        layer_info.extend_from_slice(&layer.top.to_be_bytes());
        layer_info.extend_from_slice(&layer.left.to_be_bytes());
        layer_info.extend_from_slice(&bottom.to_be_bytes());
        layer_info.extend_from_slice(&right.to_be_bytes());
        layer_info.extend_from_slice(&3u16.to_be_bytes()); // R, G, B channels

        for (idx, payload) in channels.iter().enumerate() {
            layer_info.extend_from_slice(&(idx as i16).to_be_bytes());
            if is_psb {
                layer_info.extend_from_slice(&(payload.len() as u64).to_be_bytes());
            } else {
                layer_info.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            }
        }

        layer_info.extend_from_slice(b"8BIM");
        layer_info.extend_from_slice(b"norm"); // Normal blend mode
        layer_info.push(255); // Opacity
        layer_info.push(0); // Clipping: base
        layer_info.push(0); // Flags: visible
        layer_info.push(0); // Filler

        // Extra data field: mask data (0) + blending ranges (0) + padded Pascal layer name
        let mut extra = Vec::new();
        extra.extend_from_slice(&0u32.to_be_bytes()); // Layer mask / adjustment data length
        extra.extend_from_slice(&0u32.to_be_bytes()); // Layer blending ranges length
        write_pascal_string_padded(&mut extra, &layer.name, 4);

        layer_info.extend_from_slice(&(extra.len() as u32).to_be_bytes());
        layer_info.extend_from_slice(&extra);

        channel_payloads.push(channels);
    }

    for channels in channel_payloads {
        for payload in channels {
            layer_info.extend_from_slice(&payload);
        }
    }

    // Pad layer info to even length
    if layer_info.len() % 2 != 0 {
        layer_info.push(0);
    }

    let length_field_size = if is_psb { 8 } else { 4 };
    let global_layer_mask_len = 4u64;
    let section_len = length_field_size as u64 + layer_info.len() as u64 + global_layer_mask_len;

    if is_psb {
        write_u64_be(writer, section_len)?;
        write_u64_be(writer, layer_info.len() as u64)?;
    } else {
        write_u32_be(writer, section_len as u32)?;
        write_u32_be(writer, layer_info.len() as u32)?;
    }
    writer.write_all(&layer_info)?;
    write_u32_be(writer, 0)?; // Global layer mask info

    // 5. Composite Image Data (planar R, G, B, compression = 0)
    write_u16_be(writer, 0)?;
    let pixel_count = (canvas_width as usize) * (canvas_height as usize);
    let mut comp_r = Vec::with_capacity(pixel_count);
    let mut comp_g = Vec::with_capacity(pixel_count);
    let mut comp_b = Vec::with_capacity(pixel_count);
    for chunk in composite_rgb16.chunks_exact(3) {
        comp_r.push(chunk[0]);
        comp_g.push(chunk[1]);
        comp_b.push(chunk[2]);
    }
    if depth == 8 {
        for channel in [&comp_r, &comp_g, &comp_b] {
            for &s in channel {
                writer.write_all(&[(s >> 8) as u8])?;
            }
        }
    } else {
        for channel in [&comp_r, &comp_g, &comp_b] {
            for &s in channel {
                write_u16_be(writer, s)?;
            }
        }
    }

    Ok(())
}

fn write_i16_be_vec(buf: &mut Vec<u8>, v: i16) {
    buf.extend_from_slice(&v.to_be_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_psd_switches_to_psb_above_30000_px() {
        assert_eq!(PsdFormat::resolve("auto-psd", 12000, 8000), PsdFormat::Psd);
        assert_eq!(PsdFormat::resolve("auto-psd", 30000, 30000), PsdFormat::Psd);
        assert_eq!(PsdFormat::resolve("auto-psd", 30001, 4000), PsdFormat::Psb);
        assert_eq!(PsdFormat::resolve("psb", 1000, 1000), PsdFormat::Psb);
    }

    #[test]
    fn writes_valid_16bit_psd_and_psb_headers() {
        let layer = LayerFrame {
            name: "frame_01".to_string(),
            top: 0,
            left: 0,
            width: 2,
            height: 2,
            rgb16: vec![65535, 0, 0, 0, 65535, 0, 0, 0, 65535, 32768, 32768, 32768],
        };

        let mut psd_bytes = Vec::new();
        write_multilayer_psd(
            &mut psd_bytes,
            2,
            2,
            16,
            PsdFormat::Psd,
            &[layer.clone()],
            &layer.rgb16,
        )
        .expect("write psd");
        assert_eq!(&psd_bytes[0..4], b"8BPS");
        assert_eq!(u16::from_be_bytes([psd_bytes[4], psd_bytes[5]]), 1);
        assert_eq!(u16::from_be_bytes([psd_bytes[22], psd_bytes[23]]), 16);

        let mut psb_bytes = Vec::new();
        write_multilayer_psd(
            &mut psb_bytes,
            2,
            2,
            16,
            PsdFormat::Psb,
            &[layer.clone()],
            &layer.rgb16,
        )
        .expect("write psb");
        assert_eq!(&psb_bytes[0..4], b"8BPS");
        assert_eq!(u16::from_be_bytes([psb_bytes[4], psb_bytes[5]]), 2);
    }
}
