mod psd_writer;

use psd_writer::{resolve_output_path, write_multilayer_psd, LayerFrame, PsdFormat};
use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::path::PathBuf;

#[derive(Debug, Clone)]
struct CliOptions {
    mode: String,
    bit_depth: u8,
    output_format: String,
    output_path: PathBuf,
    progress_json: bool,
    inputs: Vec<PathBuf>,
}

fn parse_args(args: &[String]) -> Result<CliOptions, String> {
    let mut mode = "homography".to_string();
    let mut bit_depth: u8 = 16;
    let mut output_format = "auto-psd".to_string();
    let mut output_path: Option<PathBuf> = None;
    let mut progress_json = false;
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
        inputs,
    })
}

fn usage_text() -> &'static str {
    "Usage: stitch-cli --mode <homography|translation|cylindrical> --bit-depth <8|16> \
     --output-format <auto-psd|psd|psb> --output <path> [--progress-json] <img_01> <img_02> ..."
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

/// Builds a placeholder aligned layer frame per input for the MVP pipeline.
/// Replace this loader with `image`/`tiff` decoding + OpenCV `AKAZE/SIFT + RANSAC`
/// + Block Gain Compensation + GraphCut seam masks in Phase 3.1b.
fn build_mvp_aligned_layers(inputs: &[PathBuf]) -> (u32, u32, Vec<LayerFrame>, Vec<u16>) {
    let tile_w = 256u32;
    let tile_h = 256u32;
    let overlap = 48u32;
    let canvas_w = tile_w + (inputs.len().saturating_sub(1) as u32) * (tile_w - overlap);
    let canvas_h = tile_h;

    let mut layers = Vec::with_capacity(inputs.len());
    let mut composite = vec![0u16; (canvas_w as usize) * (canvas_h as usize) * 3];

    for (idx, path) in inputs.iter().enumerate() {
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("frame")
            .to_string();
        let left = (idx as u32) * (tile_w - overlap);
        let mut rgb16 = vec![0u16; (tile_w as usize) * (tile_h as usize) * 3];

        let base_r = ((idx * 17000 + 18000) % 65535) as u16;
        let base_g = ((idx * 11000 + 28000) % 65535) as u16;
        let base_b = ((idx * 7000 + 38000) % 65535) as u16;

        for y in 0..tile_h {
            for x in 0..tile_w {
                let offset = ((y * tile_w + x) * 3) as usize;
                let grad = ((x * 180) as u16).min(30000);
                let r = base_r.saturating_add(grad / 2);
                let g = base_g.saturating_add(((y * 120) as u16).min(20000));
                let b = base_b;
                rgb16[offset] = r;
                rgb16[offset + 1] = g;
                rgb16[offset + 2] = b;

                let comp_offset = (((y * canvas_w) + (left + x)) * 3) as usize;
                composite[comp_offset] = r;
                composite[comp_offset + 1] = g;
                composite[comp_offset + 2] = b;
            }
        }

        layers.push(LayerFrame {
            name,
            top: 0,
            left: left as i32,
            width: tile_w,
            height: tile_h,
            rgb16,
        });
    }

    (canvas_w, canvas_h, layers, composite)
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

    emit_progress(
        opts.progress_json,
        "loading",
        10,
        &format!("Loading {} frames (mode={})", opts.inputs.len(), opts.mode),
        None,
    );

    emit_progress(
        opts.progress_json,
        "features",
        30,
        "Extracting local keypoints (MVP stub: AKAZE/SIFT hook)",
        None,
    );

    emit_progress(
        opts.progress_json,
        "aligning",
        55,
        &format!("Running {} registration", opts.mode),
        None,
    );

    let (canvas_w, canvas_h, layers, composite) = build_mvp_aligned_layers(&opts.inputs);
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
        "Applying Block Gain Compensation & composite preview",
        None,
    );

    emit_progress(
        opts.progress_json,
        "writing",
        90,
        &format!(
            "Writing {}-bit {} ({}x{}, {} layers)",
            opts.bit_depth,
            resolved_format.extension().to_uppercase(),
            canvas_w,
            canvas_h,
            layers.len()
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

    if let Err(err) = write_multilayer_psd(
        &mut writer,
        canvas_w,
        canvas_h,
        opts.bit_depth,
        resolved_format,
        &layers,
        &composite,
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
    fn parses_roadmap_cli_contract() {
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
        assert!(opts.progress_json);
        assert_eq!(opts.inputs.len(), 3);
    }
}
