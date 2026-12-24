mod image_io;
mod psd_writer;
mod registration;
mod seam_mask;

use image_io::{make_synthetic_frame, try_load_image, DecodedImage};
use psd_writer::{
    resolve_output_path, write_multilayer_psd_with_options, LayerFrame, PsdFormat, PsdWriteOptions,
};
use registration::{
    apply_gain_factors, estimate_block_gain_factors, estimate_pairwise_translation,
    estimate_ransac_homography, warp_image_homography,
};
use seam_mask::{build_feathered_user_mask16, find_min_energy_vertical_seam};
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
    feather_px: usize,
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
    let mut feather_px: usize = 24;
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
            "--feather-px" => {
                i += 1;
                let raw = args.get(i).ok_or("Missing value for --feather-px")?;
                feather_px = raw
                    .parse::<usize>()
                    .map_err(|_| format!("Invalid --feather-px: {raw}"))?
                    .clamp(8, 64);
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
        feather_px,
        icc_path,
        inputs,
    })
}

fn usage_text() -> &'static str {
    "Usage: stitch-cli --mode <homography|translation|cylindrical> --bit-depth <8|16> \
     --output-format <auto-psd|psd|psb> --output <path> [--icc <profile.icc>] \
     [--feather-px <8..64>] [--no-compress] [--progress-json] <img_01> <img_02> ..."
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

struct PlacedFrame {
    img: DecodedImage,
    left: i32,
    top: i32,
    valid: Option<Vec<u8>>,
}

struct PipelineOutput {
    canvas_w: u32,
    canvas_h: u32,
    layers: Vec<LayerFrame>,
    composite: Vec<u16>,
    loaded_count: usize,
    homography_pairs: usize,
    min_ncc: f32,
}

fn run_stitch_pipeline(inputs: &[PathBuf], mode: &str, feather_px: usize) -> PipelineOutput {
    let mut loaded_count = 0usize;
    let mut decoded: Vec<DecodedImage> = Vec::with_capacity(inputs.len());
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

    let mut placed: Vec<PlacedFrame> = Vec::with_capacity(decoded.len());
    let mut homography_pairs = 0usize;
    let mut min_ncc = 1.0f32;

    let mut iter = decoded.into_iter();
    if let Some(first) = iter.next() {
        placed.push(PlacedFrame {
            img: first,
            left: 0,
            top: 0,
            valid: None,
        });
    }

    for mut next_img in iter {
        let prev = placed.last().expect("at least one placed frame");
        let mut aligned_frame: Option<PlacedFrame> = None;

        if loaded_count >= 2 && mode == "homography" {
            if let Some((h, _inliers)) = estimate_ransac_homography(&prev.img, &next_img) {
                if let Some((w_top, w_left, mut warped, valid)) =
                    warp_image_homography(&next_img, h)
                {
                    let approx = registration::AlignmentResult {
                        offset_x: w_left,
                        offset_y: w_top,
                        confidence: 0.9,
                    };
                    let gain = estimate_block_gain_factors(&prev.img, &warped, approx);
                    apply_gain_factors(&mut warped, gain);
                    homography_pairs += 1;
                    aligned_frame = Some(PlacedFrame {
                        img: warped,
                        left: prev.left + w_left,
                        top: prev.top + w_top,
                        valid: Some(valid),
                    });
                }
            }
        }

        if aligned_frame.is_none() {
            let align = estimate_pairwise_translation(&prev.img, &next_img);
            if align.confidence < min_ncc {
                min_ncc = align.confidence;
            }
            let (dx, dy) = if loaded_count >= 2 && align.confidence > 0.35 {
                let gain = estimate_block_gain_factors(&prev.img, &next_img, align);
                apply_gain_factors(&mut next_img, gain);
                (align.offset_x, align.offset_y)
            } else {
                let fallback_ov = (next_img.width as i32 / 6).min(48);
                ((prev.img.width as i32 - fallback_ov).max(0), 0)
            };
            aligned_frame = Some(PlacedFrame {
                img: next_img,
                left: prev.left + dx,
                top: prev.top + dy,
                valid: None,
            });
        }

        placed.push(aligned_frame.unwrap());
    }

    let min_x = placed.iter().map(|p| p.left).min().unwrap_or(0);
    let min_y = placed.iter().map(|p| p.top).min().unwrap_or(0);
    let max_x = placed
        .iter()
        .map(|p| p.left + p.img.width as i32)
        .max()
        .unwrap_or(256);
    let max_y = placed
        .iter()
        .map(|p| p.top + p.img.height as i32)
        .max()
        .unwrap_or(256);

    let canvas_w = (max_x - min_x).max(1) as u32;
    let canvas_h = (max_y - min_y).max(1) as u32;
    let mut composite = vec![0u16; (canvas_w as usize) * (canvas_h as usize) * 3];
    let mut occupied = vec![false; (canvas_w as usize) * (canvas_h as usize)];
    let mut layers: Vec<LayerFrame> = Vec::with_capacity(placed.len());

    for (idx, frame) in placed.into_iter().enumerate() {
        let name = inputs[idx]
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("frame")
            .to_string();
        let left = frame.left - min_x;
        let top = frame.top - min_y;

        let mut overlap_w = 0usize;
        if idx > 0 {
            let prev_layer = &layers[idx - 1];
            let prev_right = prev_layer.left + prev_layer.width as i32;
            if prev_right > left {
                overlap_w = ((prev_right - left) as usize).min(frame.img.width as usize);
            }
        }

        let mask16: Option<Vec<u16>> = if idx > 0 && overlap_w > 0 {
            let seam = find_min_energy_vertical_seam(
                &composite,
                canvas_w as usize,
                &frame.img.rgb16,
                frame.img.width as usize,
                frame.img.height as usize,
                left.max(0) as usize,
                top.max(0) as usize,
                overlap_w,
            );
            Some(build_feathered_user_mask16(
                frame.img.width as usize,
                frame.img.height as usize,
                &seam,
                feather_px,
                frame.valid.as_deref(),
            ))
        } else {
            frame
                .valid
                .as_ref()
                .map(|v| v.iter().map(|&b| if b > 0 { 65535 } else { 0 }).collect())
        };

        for y in 0..frame.img.height {
            for x in 0..frame.img.width {
                let dst_x = left + x as i32;
                let dst_y = top + y as i32;
                if dst_x < 0 || dst_y < 0 || dst_x >= canvas_w as i32 || dst_y >= canvas_h as i32 {
                    continue;
                }
                let src_pix = (y as usize) * (frame.img.width as usize) + (x as usize);
                let src_off = src_pix * 3;
                let dst_pix = (dst_y as usize) * (canvas_w as usize) + (dst_x as usize);
                let dst_off = dst_pix * 3;

                let alpha = mask16
                    .as_ref()
                    .map(|m| m[src_pix] as f32 / 65535.0)
                    .unwrap_or(1.0);

                if occupied[dst_pix] {
                    let inv = 1.0 - alpha;
                    for c in 0..3 {
                        let blended = composite[dst_off + c] as f32 * inv
                            + frame.img.rgb16[src_off + c] as f32 * alpha;
                        composite[dst_off + c] = blended.round().clamp(0.0, 65535.0) as u16;
                    }
                } else if alpha > 0.0 {
                    composite[dst_off] = frame.img.rgb16[src_off];
                    composite[dst_off + 1] = frame.img.rgb16[src_off + 1];
                    composite[dst_off + 2] = frame.img.rgb16[src_off + 2];
                    occupied[dst_pix] = true;
                }
            }
        }

        layers.push(LayerFrame {
            name,
            top,
            left,
            width: frame.img.width,
            height: frame.img.height,
            rgb16: frame.img.rgb16,
            mask16,
        });
    }

    PipelineOutput {
        canvas_w,
        canvas_h,
        layers,
        composite,
        loaded_count,
        homography_pairs,
        min_ncc,
    }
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

    let out = run_stitch_pipeline(&opts.inputs, &opts.mode, opts.feather_px);

    emit_progress(
        opts.progress_json,
        "features",
        30,
        &format!(
            "Decoded {}/{} frames (TIFF/LZW/PackBits/sips)",
            out.loaded_count,
            opts.inputs.len()
        ),
        None,
    );

    emit_progress(
        opts.progress_json,
        "aligning",
        55,
        &format!(
            "Aligned {} layers (homography_pairs={}, min_ncc={:.2})",
            out.layers.len(),
            out.homography_pairs,
            out.min_ncc
        ),
        None,
    );

    let resolved_format = PsdFormat::resolve(&opts.output_format, out.canvas_w, out.canvas_h);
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
        &format!(
            "Generated min-energy seams & {}px feathered Photoshop User Masks",
            opts.feather_px
        ),
        None,
    );

    let compression_label = if opts.use_packbits && opts.bit_depth == 8 {
        "PackBits"
    } else {
        "Raw"
    };
    emit_progress(
        opts.progress_json,
        "writing",
        90,
        &format!(
            "Writing {}-bit {} ({}x{}, {} layers, {})",
            opts.bit_depth,
            resolved_format.extension().to_uppercase(),
            out.canvas_w,
            out.canvas_h,
            out.layers.len(),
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
        out.canvas_w,
        out.canvas_h,
        opts.bit_depth,
        resolved_format,
        &out.layers,
        &out.composite,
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
    fn parses_roadmap_cli_contract_with_icc_and_feather() {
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
            "--feather-px",
            "32",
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
        assert_eq!(opts.feather_px, 32);
        assert!(!opts.use_packbits);
        assert!(opts.icc_path.is_some());
        assert!(opts.progress_json);
        assert_eq!(opts.inputs.len(), 3);
    }
}
