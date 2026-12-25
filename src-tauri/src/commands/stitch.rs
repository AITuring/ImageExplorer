use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

pub const STITCH_PROGRESS_EVENT: &str = "stitch:progress";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StitchJobRequest {
    pub input_paths: Vec<String>,
    pub output_path: String,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_bit_depth")]
    pub bit_depth: u8,
    #[serde(default = "default_output_format")]
    pub output_format: String,
    #[serde(default)]
    pub cli_path: Option<String>,
    #[serde(default)]
    pub job_id: Option<String>,
}

fn default_mode() -> String {
    "homography".to_string()
}

fn default_bit_depth() -> u8 {
    16
}

fn default_output_format() -> String {
    "auto-psd".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StitchProgressPayload {
    pub job_id: String,
    pub stage: String,
    pub percent: u8,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StitchCliAvailability {
    pub available: bool,
    pub executable: String,
}

fn active_jobs() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn candidate_stitch_cli_paths() -> Vec<PathBuf> {
    let mut candidates = Vec::new();

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(exe_dir) = current_exe.parent() {
            candidates.push(exe_dir.join("stitch-cli"));
            if let Some(contents_dir) = exe_dir.parent() {
                candidates.push(contents_dir.join("Resources").join("stitch-cli"));
            }
        }
    }

    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            candidates.push(
                PathBuf::from(trimmed)
                    .join(".cargo")
                    .join("bin")
                    .join("stitch-cli"),
            );
        }
    }

    candidates.push(PathBuf::from("/opt/homebrew/bin/stitch-cli"));
    candidates.push(PathBuf::from("/usr/local/bin/stitch-cli"));
    candidates
}

fn resolve_cli_executable(override_path: Option<&str>) -> String {
    if let Some(raw) = override_path {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    if let Ok(env_path) = std::env::var("STITCH_CLI_PATH") {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    for candidate in candidate_stitch_cli_paths() {
        if candidate.is_file() {
            return candidate.to_string_lossy().into_owned();
        }
    }

    "stitch-cli".to_string()
}

pub fn build_stitch_cli_args(request: &StitchJobRequest) -> Result<Vec<String>, String> {
    let inputs: Vec<String> = request
        .input_paths
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    if inputs.len() < 2 {
        return Err("At least 2 input frames are required for stitching.".to_string());
    }

    let output = request.output_path.trim();
    if output.is_empty() {
        return Err("Output path is required.".to_string());
    }

    if request.bit_depth != 8 && request.bit_depth != 16 {
        return Err(format!(
            "Unsupported bit depth {}: expected 8 or 16.",
            request.bit_depth
        ));
    }

    let mode = match request.mode.as_str() {
        "homography" | "translation" | "cylindrical" => request.mode.as_str(),
        other => return Err(format!("Unsupported stitch mode: {other}")),
    };

    let format = match request.output_format.as_str() {
        "auto-psd" | "psd" | "psb" | "tiff" => request.output_format.as_str(),
        other => return Err(format!("Unsupported output format: {other}")),
    };

    let mut args = vec![
        "--mode".to_string(),
        mode.to_string(),
        "--bit-depth".to_string(),
        request.bit_depth.to_string(),
        "--output-format".to_string(),
        format.to_string(),
        "--output".to_string(),
        output.to_string(),
        "--progress-json".to_string(),
    ];
    args.extend(inputs);
    Ok(args)
}

pub fn parse_progress_json_line(job_id: &str, line: &str) -> Option<StitchProgressPayload> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return None;
    }

    let value: serde_json::Value = serde_json::from_str(trimmed).ok()?;
    let obj = value.as_object()?;

    let stage = obj
        .get("stage")
        .and_then(|v| v.as_str())
        .unwrap_or("aligning")
        .to_lowercase();

    let raw_percent = obj
        .get("percent")
        .or_else(|| obj.get("progress"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);

    let percent = if stage == "completed" {
        100
    } else {
        raw_percent.round().clamp(0.0, 100.0) as u8
    };

    let message = obj
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or(&stage)
        .to_string();

    let output_path = obj
        .get("output_path")
        .or_else(|| obj.get("output"))
        .and_then(|v| v.as_str())
        .map(ToString::to_string);

    let error = obj
        .get("error")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);

    Some(StitchProgressPayload {
        job_id: job_id.to_string(),
        stage,
        percent,
        message,
        output_path,
        error,
    })
}

fn generate_job_id() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    format!("stitch-{now}")
}

#[tauri::command]
pub fn check_stitch_cli_available(cli_path: Option<String>) -> StitchCliAvailability {
    let executable = resolve_cli_executable(cli_path.as_deref());
    let available = if executable.contains(std::path::MAIN_SEPARATOR) {
        Path::new(&executable).is_file()
    } else {
        Command::new(&executable)
            .arg("--help")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok()
    };
    StitchCliAvailability {
        available,
        executable,
    }
}

#[tauri::command]
pub fn cancel_stitch_job(job_id: String) -> bool {
    if let Some(flag) = active_jobs()
        .lock()
        .ok()
        .and_then(|guard| guard.get(&job_id).cloned())
    {
        flag.store(true, Ordering::SeqCst);
        return true;
    }
    false
}

#[tauri::command]
pub async fn start_stitch_job(
    app: AppHandle,
    request: StitchJobRequest,
) -> Result<StitchProgressPayload, String> {
    let args = build_stitch_cli_args(&request)?;
    let executable = resolve_cli_executable(request.cli_path.as_deref());
    let job_id = request.job_id.clone().unwrap_or_else(generate_job_id);
    let output_path = request.output_path.clone();

    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut guard = active_jobs()
            .lock()
            .map_err(|_| "Failed to acquire stitch job lock".to_string())?;
        guard.insert(job_id.clone(), Arc::clone(&cancel_flag));
    }

    let job_id_for_task = job_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _ = app.emit(
            STITCH_PROGRESS_EVENT,
            StitchProgressPayload {
                job_id: job_id_for_task.clone(),
                stage: "queued".to_string(),
                percent: 0,
                message: "Starting stitch-cli...".to_string(),
                output_path: Some(output_path.clone()),
                error: None,
            },
        );

        let mut child = Command::new(&executable)
            .args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| format!("Failed to spawn {executable}: {err}"))?;

        let stdout = child.stdout.take();
        let mut last_payload = StitchProgressPayload {
            job_id: job_id_for_task.clone(),
            stage: "loading".to_string(),
            percent: 0,
            message: "Running stitch-cli".to_string(),
            output_path: Some(output_path.clone()),
            error: None,
        };

        if let Some(stream) = stdout {
            let reader = BufReader::new(stream);
            for line_res in reader.lines() {
                if cancel_flag.load(Ordering::SeqCst) {
                    let _ = child.kill();
                    let _ = child.wait();
                    let cancelled = StitchProgressPayload {
                        job_id: job_id_for_task.clone(),
                        stage: "cancelled".to_string(),
                        percent: last_payload.percent,
                        message: "Stitch job cancelled".to_string(),
                        output_path: Some(output_path.clone()),
                        error: None,
                    };
                    let _ = app.emit(STITCH_PROGRESS_EVENT, cancelled.clone());
                    return Ok(cancelled);
                }

                if let Some(payload) = line_res
                    .ok()
                    .and_then(|line| parse_progress_json_line(&job_id_for_task, &line))
                {
                    last_payload = payload.clone();
                    let _ = app.emit(STITCH_PROGRESS_EVENT, payload);
                }
            }
        }

        let status = child
            .wait()
            .map_err(|err| format!("Failed waiting for {executable}: {err}"))?;

        let final_payload = if status.success() {
            StitchProgressPayload {
                job_id: job_id_for_task,
                stage: "completed".to_string(),
                percent: 100,
                message: "Stitch completed".to_string(),
                output_path: last_payload.output_path.or(Some(output_path)),
                error: None,
            }
        } else {
            StitchProgressPayload {
                job_id: job_id_for_task,
                stage: "failed".to_string(),
                percent: last_payload.percent,
                message: format!("stitch-cli exited with status {status}"),
                output_path: Some(output_path),
                error: last_payload
                    .error
                    .or_else(|| Some(format!("Exit status: {status}"))),
            }
        };

        let _ = app.emit(STITCH_PROGRESS_EVENT, final_payload.clone());
        Ok(final_payload)
    })
    .await
    .map_err(|err| format!("Stitch worker panicked: {err}"))?;

    if let Ok(mut guard) = active_jobs().lock() {
        guard.remove(&job_id);
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_roadmap_stitch_cli_arguments() {
        let req = StitchJobRequest {
            input_paths: vec![
                "img_01.tif".to_string(),
                "img_02.tif".to_string(),
                "img_03.tif".to_string(),
            ],
            output_path: "/path/to/exhibition/长卷_aligned.psb".to_string(),
            mode: "homography".to_string(),
            bit_depth: 16,
            output_format: "auto-psd".to_string(),
            cli_path: None,
            job_id: None,
        };

        let args = build_stitch_cli_args(&req).expect("valid stitch args");
        assert_eq!(
            args,
            vec![
                "--mode",
                "homography",
                "--bit-depth",
                "16",
                "--output-format",
                "auto-psd",
                "--output",
                "/path/to/exhibition/长卷_aligned.psb",
                "--progress-json",
                "img_01.tif",
                "img_02.tif",
                "img_03.tif",
            ]
        );
    }

    #[test]
    fn rejects_invalid_stitch_requests() {
        let req = StitchJobRequest {
            input_paths: vec!["only_one.tif".to_string()],
            output_path: "/tmp/out.psd".to_string(),
            mode: "homography".to_string(),
            bit_depth: 16,
            output_format: "auto-psd".to_string(),
            cli_path: None,
            job_id: None,
        };
        assert!(build_stitch_cli_args(&req).is_err());
    }

    #[test]
    fn parses_progress_json_and_ignores_log_noise() {
        assert!(parse_progress_json_line("job-1", "[info] loading OpenCV...").is_none());

        let parsed = parse_progress_json_line(
            "job-1",
            r#"{"stage":"blending","percent":78.6,"message":"GraphCut seam optimization"}"#,
        )
        .expect("valid json progress");

        assert_eq!(parsed.job_id, "job-1");
        assert_eq!(parsed.stage, "blending");
        assert_eq!(parsed.percent, 79);
        assert_eq!(parsed.message, "GraphCut seam optimization");
    }

    #[test]
    fn resolves_override_cli_path_first() {
        assert_eq!(
            resolve_cli_executable(Some("  /custom/bin/stitch-cli  ")),
            "/custom/bin/stitch-cli"
        );
    }
}
