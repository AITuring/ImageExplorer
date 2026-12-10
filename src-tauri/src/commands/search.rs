use ignore::{WalkBuilder, WalkState};
use regex::RegexBuilder;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{State, Window};

#[derive(Debug, Serialize, Clone)]
pub struct SearchResult {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

#[derive(Debug, Serialize)]
pub struct DirectorySearchResponse {
    pub results: Vec<SearchResult>,
    pub warning: Option<String>,
}

#[derive(Default)]
pub struct DirectorySearchState {
    requests: Mutex<HashMap<String, Arc<AtomicU64>>>,
}

impl DirectorySearchState {
    fn token_for(&self, window_label: &str) -> Result<Arc<AtomicU64>, String> {
        let mut requests = self.requests.lock().map_err(|error| error.to_string())?;
        Ok(requests
            .entry(window_label.to_string())
            .or_insert_with(|| Arc::new(AtomicU64::new(0)))
            .clone())
    }
}

#[tauri::command]
pub async fn search_directory(
    window: Window,
    state: State<'_, DirectorySearchState>,
    root: String,
    query: String,
    limit: usize,
    request_id: u64,
) -> Result<DirectorySearchResponse, String> {
    let token = state.token_for(window.label())?;
    token.fetch_max(request_id, Ordering::AcqRel);
    if token.load(Ordering::Acquire) != request_id {
        return Err("Search was superseded by a newer request".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        search_directory_blocking(&root, &query, limit, request_id, &token)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn cancel_directory_search(
    window: Window,
    state: State<'_, DirectorySearchState>,
    request_id: u64,
) -> Result<(), String> {
    state
        .token_for(window.label())?
        .fetch_max(request_id, Ordering::AcqRel);
    Ok(())
}

fn search_directory_blocking(
    root: &str,
    query: &str,
    limit: usize,
    request_id: u64,
    token: &AtomicU64,
) -> Result<DirectorySearchResponse, String> {
    let root_path = Path::new(root);
    if !root_path.is_absolute() || !root_path.is_dir() {
        return Err(format!("Search folder is unavailable: {root}"));
    }
    if query.trim().is_empty() {
        return Ok(DirectorySearchResponse {
            results: Vec::new(),
            warning: None,
        });
    }
    if query.chars().count() > 256 {
        return Err("Search query is too long".to_string());
    }
    let pattern = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map_err(|error| error.to_string())?;
    let mut builder = WalkBuilder::new(root_path);
    builder
        .hidden(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .ignore(false)
        .sort_by_file_name(|left, right| left.cmp(right));

    let mut results = Vec::new();
    let mut warning = None;
    for item in builder.build() {
        if token.load(Ordering::Acquire) != request_id {
            return Err("Search was superseded by a newer request".to_string());
        }
        let entry = match item {
            Ok(entry) => entry,
            Err(error) => {
                if warning.is_none() {
                    warning = Some(error.to_string());
                }
                continue;
            }
        };
        let path = entry.path();
        if path == root_path {
            continue;
        }
        let Some(name) = path.file_name() else {
            continue;
        };
        let name = name.to_string_lossy();
        if pattern.is_match(&name) {
            results.push(SearchResult {
                name: name.to_string(),
                path: path.to_string_lossy().to_string(),
                is_dir: entry.file_type().is_some_and(|kind| kind.is_dir()),
            });
            if results.len() >= limit.clamp(1, 10_000) {
                break;
            }
        }
    }
    Ok(DirectorySearchResponse { results, warning })
}

#[derive(serde::Deserialize)]
pub struct SearchParams {
    pub root: String,
    pub query: String,
    pub limit: Option<usize>,
}

#[tauri::command]
pub async fn search_files(params: SearchParams) -> Result<Vec<SearchResult>, String> {
    let SearchParams { root, query, limit } = params;

    if query.trim().is_empty() {
        return Ok(vec![]);
    }

    // 将计算密集型操作放到独立线程执行
    let result = tauri::async_runtime::spawn_blocking(move || {
        search_files_parallel(&root, &query, limit.unwrap_or(30))
    })
    .await
    .map_err(|e| e.to_string())?;

    result
}

fn search_files_parallel(
    root: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchResult>, String> {
    // 构建不区分大小写的正则表达式
    let pattern = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map_err(|e| e.to_string())?;

    let results = Arc::new(Mutex::new(Vec::new()));
    let found_count = Arc::new(AtomicUsize::new(0));
    let pattern = Arc::new(pattern);
    let root_str = root.to_string();

    // 使用并行遍历
    let walker = WalkBuilder::new(root)
        .hidden(false)
        .git_ignore(true)
        .max_depth(Some(5)) // 减少深度以提高速度
        .threads(4) // 使用 4 个线程
        .build_parallel();

    walker.run(|| {
        let results = Arc::clone(&results);
        let found_count = Arc::clone(&found_count);
        let pattern = Arc::clone(&pattern);
        let root_str = root_str.clone();

        Box::new(move |entry| {
            // 无锁检查是否已达到限制，避免每个文件都竞争 Mutex
            if found_count.load(Ordering::Relaxed) >= limit {
                return WalkState::Quit;
            }

            if let Ok(entry) = entry {
                let path = entry.path();

                // 跳过根目录本身
                if path.to_string_lossy() == root_str {
                    return WalkState::Continue;
                }

                if let Some(file_name) = path.file_name() {
                    let name = file_name.to_string_lossy().to_string();

                    // 匹配文件名
                    if pattern.is_match(&name) {
                        if let Ok(mut r) = results.lock() {
                            if r.len() < limit {
                                r.push(SearchResult {
                                    name,
                                    path: path.to_string_lossy().to_string(),
                                    is_dir: entry.file_type().is_some_and(|kind| kind.is_dir()),
                                });
                                found_count.store(r.len(), Ordering::Relaxed);
                            }
                            if r.len() >= limit {
                                return WalkState::Quit;
                            }
                        }
                    }
                }
            }

            WalkState::Continue
        })
    });

    let results = Arc::try_unwrap(results)
        .map_err(|_| "Failed to unwrap results")?
        .into_inner()
        .map_err(|e| e.to_string())?;

    Ok(results)
}

use crate::db::SearchEngine;
/// 智能分类文件获取
use crate::index::{IndexedFile, SharedIndex};
use crate::SharedDatabase;

#[cfg(target_os = "macos")]
fn mdfind_tag_aliases(tag: &str) -> Vec<String> {
    let mut names = vec![tag.to_string()];
    let pair = match tag.to_lowercase().as_str() {
        "red" | "红色" => Some(("Red", "红色")),
        "orange" | "橙色" => Some(("Orange", "橙色")),
        "yellow" | "黄色" => Some(("Yellow", "黄色")),
        "green" | "绿色" => Some(("Green", "绿色")),
        "blue" | "蓝色" => Some(("Blue", "蓝色")),
        "purple" | "紫色" => Some(("Purple", "紫色")),
        "gray" | "grey" | "灰色" => Some(("Gray", "灰色")),
        _ => None,
    };
    if let Some((en, zh)) = pair {
        for candidate in [en, zh] {
            if !names.iter().any(|existing| existing == candidate) {
                names.push(candidate.to_string());
            }
        }
    }
    names
}

#[derive(Debug, Clone, Serialize)]
pub struct SmartFileEntry {
    pub name: String,
    pub name_lower: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<u64>,
    pub extension: Option<String>,
    pub is_hidden: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

impl From<IndexedFile> for SmartFileEntry {
    fn from(file: IndexedFile) -> Self {
        Self {
            name: file.name,
            name_lower: file.name_lower,
            path: file.path,
            is_dir: file.is_dir,
            size: file.size,
            modified: file.modified,
            extension: file.extension,
            is_hidden: file.is_hidden,
            tags: Vec::new(),
        }
    }
}

#[cfg(target_os = "macos")]
fn find_files_by_finder_tag(tag: &str, limit: usize) -> Result<Vec<SmartFileEntry>, String> {
    use std::time::UNIX_EPOCH;

    let aliases = mdfind_tag_aliases(tag);
    let query = aliases
        .iter()
        .map(|name| {
            let escaped = name.replace('\\', "\\\\").replace('\'', "\\'");
            format!("kMDItemUserTags == '{escaped}'")
        })
        .collect::<Vec<_>>()
        .join(" || ");

    let output = std::process::Command::new("/usr/bin/mdfind")
        .arg(&query)
        .output()
        .map_err(|error| format!("Failed to query Finder tags via Spotlight: {error}"))?;
    if !output.status.success() {
        return Ok(Vec::new());
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut results = Vec::new();
    for line in stdout.lines() {
        if results.len() >= limit {
            break;
        }
        let path_str = line.trim();
        if path_str.is_empty() {
            continue;
        }
        let path = Path::new(path_str);
        let Ok(metadata) = std::fs::symlink_metadata(path) else {
            continue;
        };
        let Some(name) = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
        else {
            continue;
        };
        let is_dir = metadata.is_dir();
        let modified = metadata
            .modified()
            .ok()
            .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs());
        let extension = if is_dir {
            None
        } else {
            path.extension()
                .map(|value| value.to_string_lossy().to_string())
        };
        let tags = crate::commands::fs::read_file_tags(path);
        results.push(SmartFileEntry {
            name_lower: name.to_lowercase(),
            is_hidden: name.starts_with('.'),
            name,
            path: path_str.to_string(),
            is_dir,
            size: if is_dir { 0 } else { metadata.len() },
            modified,
            extension,
            tags,
        });
    }
    Ok(results)
}

fn escape_mdfind_literal(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('*', "")
}

fn spotlight_kind_clause(kind: &str) -> Option<&'static str> {
    match kind {
        "images" => Some("kMDItemContentTypeTree == 'public.image'"),
        "videos" => Some("kMDItemContentTypeTree == 'public.movie'"),
        "audio" => Some("kMDItemContentTypeTree == 'public.audio'"),
        "documents" => Some(
            "(kMDItemContentTypeTree == 'public.text' || kMDItemContentTypeTree == 'com.adobe.pdf' || kMDItemContentTypeTree == 'public.presentation' || kMDItemContentTypeTree == 'public.spreadsheet')",
        ),
        "archives" => Some("kMDItemContentTypeTree == 'public.archive'"),
        _ => None,
    }
}

fn build_spotlight_predicate(query: &str, kind: Option<&str>, content: bool) -> Option<String> {
    let mut clauses = Vec::new();
    let trimmed = query.trim();
    if !trimmed.is_empty() {
        let escaped = escape_mdfind_literal(trimmed);
        if content {
            clauses.push(format!(
                "(kMDItemDisplayName == \"*{escaped}*\"cdw || kMDItemTextContent == \"*{escaped}*\"cdw)"
            ));
        } else {
            clauses.push(format!("kMDItemDisplayName == \"*{escaped}*\"cdw"));
        }
    }
    if let Some(kind_str) = kind {
        if let Some(kind_clause) = spotlight_kind_clause(kind_str) {
            clauses.push(kind_clause.to_string());
        }
    }
    if clauses.is_empty() {
        None
    } else {
        Some(clauses.join(" && "))
    }
}

fn run_spotlight_query(
    query: &str,
    scope_path: Option<&str>,
    kind: Option<&str>,
    content: bool,
    limit: usize,
) -> Result<Vec<SmartFileEntry>, String> {
    #[cfg(target_os = "macos")]
    {
        let Some(predicate) = build_spotlight_predicate(query, kind, content) else {
            return Ok(Vec::new());
        };
        let mut cmd = std::process::Command::new("/usr/bin/mdfind");
        if let Some(scope) = scope_path.filter(|s| !s.trim().is_empty()) {
            cmd.arg("-onlyin").arg(scope);
        }
        cmd.arg(&predicate);
        let output = cmd
            .output()
            .map_err(|error| format!("Failed to execute Spotlight query: {error}"))?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut results = Vec::new();
        for line in stdout.lines() {
            if results.len() >= limit {
                break;
            }
            let path_str = line.trim();
            if path_str.is_empty() {
                continue;
            }
            let file_path = Path::new(path_str);
            let Ok(meta) = std::fs::metadata(file_path) else {
                continue;
            };
            let name = file_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| path_str.to_string());
            let extension = file_path
                .extension()
                .map(|e| e.to_string_lossy().to_ascii_lowercase());
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs());
            results.push(SmartFileEntry {
                name_lower: name.to_lowercase(),
                name,
                path: path_str.to_string(),
                is_dir: meta.is_dir(),
                size: meta.len(),
                modified,
                extension,
                is_hidden: file_path
                    .file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with('.')),
                tags: crate::commands::fs::read_file_tags(file_path),
            });
        }
        Ok(results)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (query, scope_path, kind, content, limit);
        Ok(Vec::new())
    }
}

#[derive(serde::Deserialize)]
struct SpotlightSmartPayload {
    #[serde(default)]
    query: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default = "default_true")]
    content: bool,
}

fn default_true() -> bool {
    true
}

/// Run a live macOS Spotlight query supporting filename, document content, kind, and scope.
#[tauri::command]
pub async fn search_spotlight(
    query: String,
    scope_path: Option<String>,
    kind: Option<String>,
    content: Option<bool>,
    limit: Option<usize>,
) -> Result<Vec<SmartFileEntry>, String> {
    let limit_val = limit.unwrap_or(200).clamp(1, 2_000);
    let include_content = content.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        run_spotlight_query(
            &query,
            scope_path.as_deref(),
            kind.as_deref(),
            include_content,
            limit_val,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn get_smart_files(
    index: tauri::State<'_, SharedIndex>,
    database: tauri::State<'_, Option<SharedDatabase>>,
    category: String,
    limit: Option<usize>,
) -> Result<Vec<SmartFileEntry>, String> {
    let limit_val = limit.unwrap_or(200);

    // Finder 标签智能视图：smart://tag:<TagName>
    if let Some(raw_payload) = category.strip_prefix("spotlight:") {
        let parsed: SpotlightSmartPayload = serde_json::from_str(raw_payload)
            .map_err(|error| format!("Invalid smart folder query: {error}"))?;
        return tauri::async_runtime::spawn_blocking(move || {
            run_spotlight_query(
                &parsed.query,
                parsed.scope.as_deref(),
                parsed.kind.as_deref(),
                parsed.content,
                limit_val,
            )
        })
        .await
        .map_err(|error| error.to_string())?;
    }

    if let Some(tag_name) = category.strip_prefix("tag:") {
        let tag_name = tag_name.trim().to_string();
        if tag_name.is_empty() {
            return Ok(Vec::new());
        }
        #[cfg(target_os = "macos")]
        {
            return tauri::async_runtime::spawn_blocking(move || {
                find_files_by_finder_tag(&tag_name, limit_val)
            })
            .await
            .map_err(|error| error.to_string())?;
        }
        #[cfg(not(target_os = "macos"))]
        {
            return Ok(Vec::new());
        }
    }

    // 定义分类扩展名
    let extensions: Vec<String> = match category.as_str() {
        "image" => vec![
            "jpg", "jpeg", "png", "gif", "bmp", "webp", "svg", "heic", "tiff", "ico",
        ],
        "video" => vec![
            "mp4", "mkv", "avi", "mov", "wmv", "webm", "m4v", "flv", "3gp",
        ],
        "audio" => vec!["mp3", "wav", "flac", "aac", "m4a", "ogg", "wma", "aiff"],
        "document" => vec![
            "pdf", "doc", "docx", "txt", "md", "rtf", "pages", "xls", "xlsx", "ppt", "pptx",
            "numbers", "key", "csv", "odt", "ods", "epub",
        ],
        "archive" => vec!["zip", "rar", "7z", "tar", "gz", "xz", "iso", "dmg"],
        "developer" => vec![
            "js", "ts", "tsx", "jsx", "rs", "py", "java", "c", "cpp", "h", "html", "css", "json",
            "yaml", "toml", "xml", "sql", "sh", "go",
        ],
        _ => return Ok(vec![]),
    }
    .iter()
    .map(|s| s.to_string())
    .collect();

    // 优先使用 SQLite 数据库（使用只读连接以支持 WAL 并发）
    if let Some(ref db) = *database.inner() {
        let conn = db.read_connection();
        let search_engine = SearchEngine::new(conn);
        let exts = extensions.clone();

        let sqlite_results = tauri::async_runtime::spawn_blocking(move || {
            search_engine.filter_by_extensions(&exts, limit_val)
        })
        .await
        .map_err(|e| e.to_string())??;

        // 转换为 SmartFileEntry 格式
        let results: Vec<SmartFileEntry> = sqlite_results
            .into_iter()
            .map(|r| SmartFileEntry {
                name: r.name,
                name_lower: r.name_lower,
                path: r.path,
                is_dir: r.is_dir,
                size: r.size as u64,
                modified: r.modified.map(|m| m as u64),
                extension: r.extension,
                is_hidden: r.is_hidden,
                tags: Vec::new(),
            })
            .collect();

        if !results.is_empty() {
            return Ok(results);
        }
    }

    // 回退到内存索引
    let index = index.inner().clone();
    let results = tauri::async_runtime::spawn_blocking(move || {
        let index = index
            .read()
            .map_err(|error| format!("Category index lock failed: {error}"))?;
        Ok::<_, String>(
            index
                .filter_by_extensions(&extensions, limit_val)
                .into_iter()
                .map(SmartFileEntry::from)
                .collect(),
        )
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::search_directory_blocking;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

    #[test]
    fn scoped_search_includes_deep_and_gitignored_files_and_can_cancel() {
        let root = std::env::temp_dir().join(format!(
            "imageexplorer-scoped-search-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("valid clock")
                .as_nanos()
        ));
        let deep = root.join("one/two/three/four/five/six/ignored");
        fs::create_dir_all(&deep).expect("create deep directory");
        fs::write(root.join(".gitignore"), "ignored/\n").expect("write ignore file");
        let file = deep.join("findme.raw");
        fs::write(&file, b"raw").expect("write deep file");

        let token = AtomicU64::new(1);
        let response = search_directory_blocking(&root.to_string_lossy(), "findme", 10, 1, &token)
            .expect("search folder");
        assert_eq!(response.results.len(), 1);
        assert_eq!(response.results[0].path, file.to_string_lossy());
        assert!(response.warning.is_none());

        token.store(2, Ordering::Release);
        assert!(
            search_directory_blocking(&root.to_string_lossy(), "findme", 10, 1, &token).is_err()
        );
        fs::remove_dir_all(root).expect("remove test directory");
    }

    #[test]
    fn build_spotlight_predicate_combines_content_and_kind_filters() {
        let pred =
            super::build_spotlight_predicate("bronze", Some("documents"), true).expect("predicate");
        assert!(pred.contains("kMDItemTextContent"));
        assert!(pred.contains("kMDItemDisplayName"));
        assert!(pred.contains("com.adobe.pdf"));
        assert!(super::build_spotlight_predicate("   ", None, true).is_none());
    }
}
