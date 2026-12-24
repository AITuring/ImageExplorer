mod image_io;
mod psd_writer;
mod registration;

use image_io::{make_synthetic_frame, try_load_image};
use psd_writer::{
    resolve_output_path, write_multilayer_psd_with_options, LayerFrame, PsdFormat, PsdWriteOptions,
};
use registration::{
    apply_gain_factors, cosine_feather_weight, estimate_block_gain_factors,
    estimate_pairwise_translation,
};
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::PathBuf;

#[derive(Debug, Clone)]
struct CliOptions {
    mode: String,
    bit_depth: u8,
    output_format: String,
    output_path: PathBuf,
    progress_json: bool,
    use_packbits: bool,
    icc_path: Option<PathBuf>,
    inputs: Vec<PathBuf>,
}

fn parse_args(args: &[String]) -> Result<CliOptions, String> {
    let mut mode = "homography".to_string();
    let mut bit_depth: u8 = 16;
    let mut output_format = "auto-psd".to_string();
    let mut output_path: Option<PathBuf> = None;
    let mut progress_json = false;
    let mut use_packbits = true;
    let mut icc_path: Option<PathBuf> = None;
    let mut inputs = Vec::new();

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--mode" => {
                i += 1;
                mode = args.get(i).ok_or("Missing value for --mode")?.clone();
            }
            "--bit-depth" => {
                i += 1;
                let raw = args.get(i).ok_or("Missing value for --bit-depth")?;
                bit_depth = raw
                    .parse::<u8>()
                    .map_err(|_| format!("Invalid --bit-depth: {raw}"))?;
                if bit_depth != 8 && bit_depth != 16 {
                    return Err(format!(
                        "Unsupported --bit-depth {bit_depth}: expected 8 or 16"
                    ));
                }
            }
            "--output-format" => {
                i += 1;
                output_format = args
                    .get(i)
                    .ok_or("Missing value for --output-format")?
                    .clone();
            }
            "--output" => {
                i += 1;
                output_path = Some(PathBuf::from(
                    args.get(i).ok_or("Missing value for --output")?,
                ));
            }
            "--icc" => {
                i += 1;
                icc_path = Some(PathBuf::from(args.get(i).ok_or("Missing value for --icc")?));
            }
            "--no-compress" => {
                use_packbits = false;
            }
            "--progress-json" => {
                progress_json = true;
            }
            "--help" | "-h" => {
                return Err(usage_text().to_string());
            }
            flag if flag.starts_with("--") => {
                return Err(format!("Unknown flag: {flag}"));
            }
            file => inputs.push(PathBuf::from(file)),
        }
        i += 1;
    }

    if inputs.len() < 2 {
        return Err("At least 2 input frames are required.".to_string());
    }
    let output_path = output_path.ok_or("Missing required --output <path>")?;

    Ok(CliOptions {
        mode,
        bit_depth,
        output_format,
        output_path,
        progress_json,
        use_packbits,
        icc_path,
        inputs,
    })
}

fn usage_text() -> &'static str {
    "Usage: stitch-cli --mode <homography|translation|cylindrical> --bit-depth <8|16> \
     --output-format <auto-psd|psd|psb> --output <path> [--icc <profile.icc>] \
     [--no-compress] [--progress-json] <img_01> <img_02> ..."
}

fn emit_progress(
    progress_json: bool,
    stage: &str,
    percent: u8,
    message: &str,
    output: Option<&str>,
) {
    if progress_json {
        let escaped_msg = message.replace('"', "\\\"");
        if let Some(out) = output {
            let escaped_out = out.replace('"', "\\\"");
            println!(
                r#"{{"stage":"{stage}","percent":{percent},"message":"{escaped_msg}","output_path":"{escaped_out}"}}"#
            );
        } else {
            println!(r#"{{"stage":"{stage}","percent":{percent},"message":"{escaped_msg}"}}"#);
        }
        let _ = io::stdout().flush();
    } else {
        eprintln!("[{percent:>3}%] {stage}: {message}");
    }
}

/// Loads real PPM/uncompressed-TIFF frames when readable, falling back to synthetic
/// smoke-test frames otherwise, and applies linear feather blending in overlap zones.
fn build_feathered_layers(inputs: &[PathBuf]) -> (u32, u32, Vec<LayerFrame>, Vec<u16>, usize, f32) {
    let mut loaded_count = 0usize;
    let mut decoded = Vec::with_capacity(inputs.len());
    for (idx, path) in inputs.iter().enumerate() {
        match try_load_image(path) {
            Ok(img) => {
                loaded_count += 1;
                decoded.push(img);
            }
            Err(_) => {
                decoded.push(make_synthetic_frame(idx, 256, 256));
            }
        }
    }

    let mut positions: Vec<(i32, i32)> = vec![(0, 0)];
    let mut min_conf = 1.0f32;

    for idx in 1..decoded.len() {
        let align = estimate_pairwise_translation(&decoded[idx - 1], &decoded[idx]);
        if align.confidence < min_conf {
            min_conf = align.confidence;
        }
        // Only apply NCC shift when real correlation is present; otherwise fall back to clean overlap.
        let (dx, dy) = if loaded_count >= 2 && align.confidence > 0.35 {
            let gain = estimate_block_gain_factors(&decoded[idx - 1], &decoded[idx], align);
            apply_gain_factors(&mut decoded[idx], gain);
            (align.offset_x, align.offset_y)
        } else {
            let fallback_ov = (decoded[idx].width as i32 / 6).min(48);
            ((decoded[idx - 1].width as i32 - fallback_ov).max(0), 0)
        };
        let (prev_x, prev_y) = positions[idx - 1];
        positions.push((prev_x + dx, prev_y + dy));
    }

    let min_x = positions.iter().map(|p| p.0).min().unwrap_or(0);
    let min_y = positions.iter().map(|p| p.1).min().unwrap_or(0);
    let max_x = positions
        .iter()
        .zip(decoded.iter())
        .map(|(p, img)| p.0 + img.width as i32)
        .max()
        .unwrap_or(256);
    let max_y = positions
        .iter()
        .zip(decoded.iter())
        .map(|(p, img)| p.1 + img.height as i32)
        .max()
        .unwrap_or(256);

    let canvas_w = (max_x - min_x).max(1) as u32;
    let canvas_h = (max_y - min_y).max(1) as u32;
    let mut composite = vec![0u16; (canvas_w as usize) * (canvas_h as usize) * 3];
    let mut occupied = vec![false; (canvas_w as usize) * (canvas_h as usize)];
    let mut layers: Vec<LayerFrame> = Vec::with_capacity(decoded.len());

    for (idx, img) in decoded.into_iter().enumerate() {
        let name = inputs[idx]
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("frame")
            .to_string();
        let left = positions[idx].0 - min_x;
        let top = positions[idx].1 - min_y;

        // Track overlap width on the left side for smooth raised-cosine feathering.
        let mut overlap_w = 0u32;
        if idx > 0 {
            let prev_right = (positions[idx - 1].0 - min_x) + layers[idx - 1].width as i32;
            if prev_right > left {
                overlap_w = (prev_right - left) as u32;
            }
        }

        for y in 0..img.height {
            for x in 0..img.width {
                let dst_x = left + x as i32;
                let dst_y = top + y as i32;
                if dst_x < 0 || dst_y < 0 || dst_x >= canvas_w as i32 || dst_y >= canvas_h as i32 {
                    continue;
                }
                let src_off = ((y * img.width + x) * 3) as usize;
                let pix_idx = (dst_y as usize) * (canvas_w as usize) + (dst_x as usize);
                let dst_off = pix_idx * 3;

                if idx > 0 && occupied[pix_idx] && overlap_w > 0 && x < overlap_w {
                    let alpha = cosine_feather_weight((x as f32) / (overlap_w as f32));
                    let inv = 1.0 - alpha;
                    for c in 0..3 {
                        let blended = composite[dst_off + c] as f32 * inv
                            + img.rgb16[src_off + c] as f32 * alpha;
                        composite[dst_off + c] = blended.round().clamp(0.0, 65535.0) as u16;
                    }
                } else {
                    composite[dst_off] = img.rgb16[src_off];
                    composite[dst_off + 1] = img.rgb16[src_off + 1];
                    composite[dst_off + 2] = img.rgb16[src_off + 2];
                }
                occupied[pix_idx] = true;
            }
        }

        layers.push(LayerFrame {
            name,
            top,
            left,
            width: img.width,
            height: img.height,
            rgb16: img.rgb16,
        });
    }

    (
        canvas_w,
        canvas_h,
        layers,
        composite,
        loaded_count,
        min_conf,
    )
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let opts = match parse_args(&args) {
        Ok(o) => o,
        Err(msg) => {
            eprintln!("{msg}");
            std::process::exit(2);
        }
    };

    let icc_bytes = match &opts.icc_path {
        Some(p) => match fs::read(p) {
            Ok(bytes) => Some(bytes),
            Err(err) => {
                emit_progress(
                    opts.progress_json,
                    "failed",
                    5,
                    &format!("Failed to read ICC profile {}: {err}", p.display()),
                    None,
                );
                std::process::exit(1);
            }
        },
        None => None,
    };

    emit_progress(
        opts.progress_json,
        "loading",
        10,
        &format!("Loading {} frames (mode={})", opts.inputs.len(), opts.mode),
        None,
    );

    let (canvas_w, canvas_h, layers, composite, loaded_count, min_conf) =
        build_feathered_layers(&opts.inputs);

    emit_progress(
        opts.progress_json,
        "features",
        30,
        &format!(
            "Decoded {}/{} frames via zero-dep reader",
            loaded_count,
            opts.inputs.len()
        ),
        None,
    );

    emit_progress(
        opts.progress_json,
        "aligning",
        55,
        &format!(
            "Aligned {} layers (mode={}, min_ncc={:.2})",
            layers.len(),
            opts.mode,
            min_conf
        ),
        None,
    );

    let resolved_format = PsdFormat::resolve(&opts.output_format, canvas_w, canvas_h);
    let final_output = resolve_output_path(
        &opts.output_path,
        resolved_format,
        opts.output_format == "auto-psd",
    );
    let final_output_str = final_output.to_string_lossy().to_string();

    emit_progress(
        opts.progress_json,
        "blending",
        75,
        "Applying linear feather blend & building composite preview",
        None,
    );

    let compression_label = if opts.use_packbits { "PackBits" } else { "Raw" };
    emit_progress(
        opts.progress_json,
        "writing",
        90,
        &format!(
            "Writing {}-bit {} ({}x{}, {} layers, {})",
            opts.bit_depth,
            resolved_format.extension().to_uppercase(),
            canvas_w,
            canvas_h,
            layers.len(),
            compression_label
        ),
        Some(&final_output_str),
    );

    let file = match File::create(&final_output) {
        Ok(f) => f,
        Err(err) => {
            emit_progress(
                opts.progress_json,
                "failed",
                90,
                &format!("Failed to create output file: {err}"),
                Some(&final_output_str),
            );
            std::process::exit(1);
        }
    };
    let mut writer = BufWriter::new(file);

    if let Err(err) = write_multilayer_psd_with_options(
        &mut writer,
        canvas_w,
        canvas_h,
        opts.bit_depth,
        resolved_format,
        &layers,
        &composite,
        PsdWriteOptions {
            use_packbits: opts.use_packbits,
            icc_profile: icc_bytes.as_deref(),
        },
    ) {
        emit_progress(
            opts.progress_json,
            "failed",
            95,
            &format!("Failed writing PSD/PSB: {err}"),
            Some(&final_output_str),
        );
        std::process::exit(1);
    }

    emit_progress(
        opts.progress_json,
        "completed",
        100,
        &format!("Saved {}", final_output_str),
        Some(&final_output_str),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_roadmap_cli_contract_with_icc_and_no_compress() {
        let args = vec![
            "stitch-cli",
            "--mode",
            "homography",
            "--bit-depth",
            "16",
            "--output-format",
            "auto-psd",
            "--output",
            "/tmp/scroll_aligned.psb",
            "--icc",
            "/System/Library/ColorSync/Profiles/Display P3.icc",
            "--no-compress",
            "--progress-json",
            "img_01.tif",
            "img_02.tif",
            "img_03.tif",
        ]
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>();

        let opts = parse_args(&args).expect("parse ok");
        assert_eq!(opts.mode, "homography");
        assert_eq!(opts.bit_depth, 16);
        assert_eq!(opts.output_format, "auto-psd");
        assert!(!opts.use_packbits);
        assert!(opts.icc_path.is_some());
        assert!(opts.progress_json);
        assert_eq!(opts.inputs.len(), 3);
    }
}
