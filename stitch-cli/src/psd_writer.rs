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
    /// Optional feathered Photoshop User Mask (length = width * height, 0..=65535).
    pub mask16: Option<Vec<u16>>,
}

#[derive(Debug, Clone, Copy)]
pub struct PsdWriteOptions<'a> {
    /// Use PackBits (RLE, compression = 1) per scanline to reduce PSD/PSB file size.
    pub use_packbits: bool,
    /// Optional raw ICC profile bytes embedded as Image Resource ID `1039` (Display P3 / Adobe RGB).
    pub icc_profile: Option<&'a [u8]>,
}

impl<'a> Default for PsdWriteOptions<'a> {
    fn default() -> Self {
        Self {
            use_packbits: true,
            icc_profile: None,
        }
    }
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

fn write_i16_be_vec(buf: &mut Vec<u8>, v: i16) {
    buf.extend_from_slice(&v.to_be_bytes());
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

/// Encodes one scanline using Adobe PackBits (ByteRun1) RLE compression.
pub fn packbits_encode_row(row: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(row.len() + (row.len() / 64) + 2);
    let mut i = 0;
    let n = row.len();

    while i < n {
        // Check for a run of identical bytes (min length 3 to be worthwhile, max 128).
        let mut run_len = 1;
        while i + run_len < n && run_len < 128 && row[i + run_len] == row[i] {
            run_len += 1;
        }
        if run_len >= 3 {
            // Header byte = 257 - run_len (as signed i8: -(run_len - 1)).
            out.push((257 - run_len) as u8);
            out.push(row[i]);
            i += run_len;
            continue;
        }

        // Literal run until a 3+ repeat run starts or length hits 128.
        let lit_start = i;
        let mut lit_len = 0;
        while i < n && lit_len < 128 {
            if i + 2 < n && row[i] == row[i + 1] && row[i] == row[i + 2] {
                break;
            }
            i += 1;
            lit_len += 1;
        }
        out.push((lit_len - 1) as u8);
        out.extend_from_slice(&row[lit_start..lit_start + lit_len]);
    }
    out
}

fn encode_channel_plane(
    samples: &[u16],
    width: usize,
    height: usize,
    depth: u16,
    is_psb: bool,
    use_packbits: bool,
) -> Vec<u8> {
    let bytes_per_sample = if depth == 8 { 1 } else { 2 };
    let row_bytes_len = width * bytes_per_sample;

    let mut raw_bytes = Vec::with_capacity(samples.len() * bytes_per_sample);
    if depth == 8 {
        for &s in samples {
            raw_bytes.push((s >> 8) as u8);
        }
    } else {
        for &s in samples {
            raw_bytes.extend_from_slice(&s.to_be_bytes());
        }
    }

    if !use_packbits {
        let mut out = Vec::with_capacity(2 + raw_bytes.len());
        out.extend_from_slice(&0u16.to_be_bytes()); // Raw
        out.extend_from_slice(&raw_bytes);
        return out;
    }

    let mut encoded_rows: Vec<Vec<u8>> = Vec::with_capacity(height);
    let mut total_payload = 0usize;
    for r in 0..height {
        let start = r * row_bytes_len;
        let end = start + row_bytes_len;
        let enc = packbits_encode_row(&raw_bytes[start..end]);
        total_payload += enc.len();
        encoded_rows.push(enc);
    }

    let count_entry_size = if is_psb { 4 } else { 2 };
    let mut out = Vec::with_capacity(2 + height * count_entry_size + total_payload);
    out.extend_from_slice(&1u16.to_be_bytes()); // RLE PackBits
    for row in &encoded_rows {
        if is_psb {
            out.extend_from_slice(&(row.len() as u32).to_be_bytes());
        } else {
            out.extend_from_slice(&(row.len() as u16).to_be_bytes());
        }
    }
    for row in encoded_rows {
        out.extend_from_slice(&row);
    }
    out
}

/// Builds the Image Resources section containing optional ICC Profile (`Resource ID 1039`).
fn build_image_resources_section(icc_profile: Option<&[u8]>) -> Vec<u8> {
    let Some(icc) = icc_profile else {
        return Vec::new();
    };
    if icc.is_empty() {
        return Vec::new();
    }

    let mut buf = Vec::with_capacity(12 + icc.len() + 2);
    buf.extend_from_slice(b"8BIM");
    buf.extend_from_slice(&1039u16.to_be_bytes()); // ICC Profile resource ID
                                                   // Empty Pascal string padded to even byte count (2 zero bytes)
    buf.extend_from_slice(&[0u8, 0u8]);
    buf.extend_from_slice(&(icc.len() as u32).to_be_bytes());
    buf.extend_from_slice(icc);
    if icc.len() % 2 != 0 {
        buf.push(0);
    }
    buf
}

/// Writes a valid binary Adobe Photoshop PSD (v1) or PSB (v2) file with:
/// - `8BPS` header
/// - Optional ICC Profile (`Resource ID 1039`)
/// - Multi-layer RGB channel data (Raw or PackBits RLE)
/// - Composite `Image Data` preview segment (Raw or PackBits RLE)
pub fn write_multilayer_psd_with_options<W: Write>(
    writer: &mut W,
    canvas_width: u32,
    canvas_height: u32,
    bit_depth: u8,
    format: PsdFormat,
    layers: &[LayerFrame],
    composite_rgb16: &[u16],
    options: PsdWriteOptions<'_>,
) -> io::Result<()> {
    let depth = if bit_depth == 8 { 8u16 } else { 16u16 };
    let is_psb = format == PsdFormat::Psb;
    // macOS QuickLook (ImageIO) renders 16-bit PackBits (compression=1) as solid black;
    // use PackBits RLE for 8-bit and Raw (compression=0) for 16-bit for dual QuickLook + Photoshop compatibility.
    let effective_packbits = options.use_packbits && depth == 8;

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

    // 3. Image Resources Section (ICC Profile resource ID 1039 if provided)
    let resources = build_image_resources_section(options.icc_profile);
    write_u32_be(writer, resources.len() as u32)?;
    writer.write_all(&resources)?;

    // 4. Layer and Mask Information Section
    let mut layer_info = Vec::new();
    let layer_count = layers.len() as i16;
    write_i16_be_vec(&mut layer_info, layer_count);

    let mut channel_payloads: Vec<Vec<(i16, Vec<u8>)>> = Vec::with_capacity(layers.len());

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

        let mut channels: Vec<(i16, Vec<u8>)> = vec![
            (
                0,
                encode_channel_plane(
                    &r,
                    layer.width as usize,
                    layer.height as usize,
                    depth,
                    is_psb,
                    effective_packbits,
                ),
            ),
            (
                1,
                encode_channel_plane(
                    &g,
                    layer.width as usize,
                    layer.height as usize,
                    depth,
                    is_psb,
                    effective_packbits,
                ),
            ),
            (
                2,
                encode_channel_plane(
                    &b,
                    layer.width as usize,
                    layer.height as usize,
                    depth,
                    is_psb,
                    effective_packbits,
                ),
            ),
        ];

        let has_mask = layer
            .mask16
            .as_ref()
            .is_some_and(|m| m.len() == pixel_count);
        if let Some(ref mask) = layer.mask16 {
            if mask.len() == pixel_count {
                channels.push((
                    -2,
                    encode_channel_plane(
                        mask,
                        layer.width as usize,
                        layer.height as usize,
                        depth,
                        is_psb,
                        effective_packbits,
                    ),
                ));
            }
        }

        let bottom = layer.top + layer.height as i32;
        let right = layer.left + layer.width as i32;

        layer_info.extend_from_slice(&layer.top.to_be_bytes());
        layer_info.extend_from_slice(&layer.left.to_be_bytes());
        layer_info.extend_from_slice(&bottom.to_be_bytes());
        layer_info.extend_from_slice(&right.to_be_bytes());
        layer_info.extend_from_slice(&(channels.len() as u16).to_be_bytes());

        for (channel_id, payload) in &channels {
            layer_info.extend_from_slice(&channel_id.to_be_bytes());
            if is_psb {
                layer_info.extend_from_slice(&(payload.len() as u64).to_be_bytes());
            } else {
                layer_info.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            }
        }

        layer_info.extend_from_slice(b"8BIM");
        layer_info.extend_from_slice(b"norm");
        layer_info.push(255);
        layer_info.push(0);
        layer_info.push(0);
        layer_info.push(0);

        let mut extra = Vec::new();
        if has_mask {
            // 20-byte Photoshop Layer Mask Data block
            extra.extend_from_slice(&20u32.to_be_bytes());
            extra.extend_from_slice(&layer.top.to_be_bytes());
            extra.extend_from_slice(&layer.left.to_be_bytes());
            extra.extend_from_slice(&bottom.to_be_bytes());
            extra.extend_from_slice(&right.to_be_bytes());
            extra.push(0); // Default color outside mask rect = hidden
            extra.push(0); // Flags = enabled, canvas-relative
            extra.extend_from_slice(&[0u8, 0u8]); // Padding
        } else {
            extra.extend_from_slice(&0u32.to_be_bytes());
        }
        extra.extend_from_slice(&0u32.to_be_bytes());
        write_pascal_string_padded(&mut extra, &layer.name, 4);

        layer_info.extend_from_slice(&(extra.len() as u32).to_be_bytes());
        layer_info.extend_from_slice(&extra);

        channel_payloads.push(channels);
    }

    for channels in channel_payloads {
        for (_id, payload) in channels {
            layer_info.extend_from_slice(&payload);
        }
    }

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
    write_u32_be(writer, 0)?;

    // 5. Composite Image Data (planar R, G, B)
    let pixel_count = (canvas_width as usize) * (canvas_height as usize);
    let mut comp_r = Vec::with_capacity(pixel_count);
    let mut comp_g = Vec::with_capacity(pixel_count);
    let mut comp_b = Vec::with_capacity(pixel_count);
    for chunk in composite_rgb16.chunks_exact(3) {
        comp_r.push(chunk[0]);
        comp_g.push(chunk[1]);
        comp_b.push(chunk[2]);
    }

    if !effective_packbits {
        write_u16_be(writer, 0)?;
        for channel in [&comp_r, &comp_g, &comp_b] {
            if depth == 8 {
                for &s in channel {
                    writer.write_all(&[(s >> 8) as u8])?;
                }
            } else {
                for &s in channel {
                    write_u16_be(writer, s)?;
                }
            }
        }
    } else {
        write_u16_be(writer, 1)?;
        let bytes_per_sample = if depth == 8 { 1 } else { 2 };
        let row_bytes_len = (canvas_width as usize) * bytes_per_sample;
        let mut encoded_rows: Vec<Vec<u8>> = Vec::with_capacity((canvas_height as usize) * 3);

        for channel in [&comp_r, &comp_g, &comp_b] {
            let mut raw = Vec::with_capacity(channel.len() * bytes_per_sample);
            if depth == 8 {
                for &s in channel {
                    raw.push((s >> 8) as u8);
                }
            } else {
                for &s in channel {
                    raw.extend_from_slice(&s.to_be_bytes());
                }
            }
            for r in 0..(canvas_height as usize) {
                let start = r * row_bytes_len;
                encoded_rows.push(packbits_encode_row(&raw[start..start + row_bytes_len]));
            }
        }

        for row in &encoded_rows {
            if is_psb {
                write_u32_be(writer, row.len() as u32)?;
            } else {
                write_u16_be(writer, row.len() as u16)?;
            }
        }
        for row in encoded_rows {
            writer.write_all(&row)?;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packbits_decode_row(encoded: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < encoded.len() {
            let header = encoded[i] as i8;
            i += 1;
            if header >= 0 {
                let count = (header as usize) + 1;
                out.extend_from_slice(&encoded[i..i + count]);
                i += count;
            } else if header != -128 {
                let count = (1 - (header as i32)) as usize;
                let byte = encoded[i];
                i += 1;
                out.resize(out.len() + count, byte);
            }
        }
        out
    }

    #[test]
    fn packbits_roundtrips_repeats_and_literals() {
        let mut sample = vec![42u8; 20];
        sample.extend_from_slice(&[1, 2, 3, 4, 5, 6, 7]);
        sample.extend_from_slice(&[255u8; 10]);
        let enc = packbits_encode_row(&sample);
        assert!(enc.len() < sample.len());
        assert_eq!(packbits_decode_row(&enc), sample);
    }

    #[test]
    fn auto_psd_switches_to_psb_above_30000_px() {
        assert_eq!(PsdFormat::resolve("auto-psd", 12000, 8000), PsdFormat::Psd);
        assert_eq!(PsdFormat::resolve("auto-psd", 30000, 30000), PsdFormat::Psd);
        assert_eq!(PsdFormat::resolve("auto-psd", 30001, 4000), PsdFormat::Psb);
        assert_eq!(PsdFormat::resolve("psb", 1000, 1000), PsdFormat::Psb);
    }

    #[test]
    fn embeds_icc_resource_1039_and_writes_packbits_psd() {
        let layer = LayerFrame {
            name: "frame_01".to_string(),
            top: 0,
            left: 0,
            width: 4,
            height: 2,
            rgb16: vec![65535u16; 4 * 2 * 3],
            mask16: Some(vec![65535u16; 4 * 2]),
        };
        let fake_icc = b"FAKE_ICC_PROFILE_BYTES";
        let mut out = Vec::new();
        write_multilayer_psd_with_options(
            &mut out,
            4,
            2,
            16,
            PsdFormat::Psd,
            &[layer.clone()],
            &layer.rgb16,
            PsdWriteOptions {
                use_packbits: true,
                icc_profile: Some(fake_icc),
            },
        )
        .expect("write packbits psd with icc");

        assert_eq!(&out[0..4], b"8BPS");
        assert_eq!(u16::from_be_bytes([out[4], out[5]]), 1);
        // Image Resources section starts at offset 26 (header) + 4 (color mode len = 0) = 30
        let res_len = u32::from_be_bytes([out[30], out[31], out[32], out[33]]) as usize;
        assert!(res_len > fake_icc.len());
        assert_eq!(&out[34..38], b"8BIM");
        assert_eq!(u16::from_be_bytes([out[38], out[39]]), 1039);
    }
}
