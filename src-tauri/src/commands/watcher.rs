use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::AppHandle;

/// Debounce window for batching rapid FSEvents notifications into a single
/// directory refresh signal (per 2027 roadmap Phase 1 PR 4).
pub(crate) const WATCHER_COALESCE_WINDOW: Duration = Duration::from_millis(150);

/// Upper bound on coalescing wait so continuous burst writes (e.g. SD card
/// ingest) still flush periodic UI updates instead of starving.
pub(crate) const WATCHER_MAX_BATCH_WAIT: Duration = Duration::from_millis(500);

pub struct WatcherState {
    /// 多路径监听：key 为目录路径，value 为 watcher 实例
    watchers: HashMap<String, WatchEntry>,
}

struct WatchEntry {
    _watcher: RecommendedWatcher,
    references: usize,
}

impl WatcherState {
    pub fn new() -> Self {
        Self {
            watchers: HashMap::new(),
        }
    }
}

impl Default for WatcherState {
    fn default() -> Self {
        Self::new()
    }
}

/// Wait for the next watcher event and coalesce any subsequent events arriving
/// within `debounce_window` (capped by `max_wait`) into a single batch.
/// Returns `(should_notify, disconnected)`.
fn drain_coalesced_batch<T, E: std::fmt::Debug>(
    rx: &Receiver<Result<T, E>>,
    debounce_window: Duration,
    max_wait: Duration,
) -> (bool, bool) {
    let first = match rx.recv() {
        Ok(res) => res,
        Err(_) => return (false, true),
    };

    let mut changed = false;
    match first {
        Ok(_) => changed = true,
        Err(e) => eprintln!("Watch error: {:?}", e),
    }

    if !changed {
        return (false, false);
    }

    let deadline = Instant::now() + max_wait;
    loop {
        let now = Instant::now();
        if now >= deadline {
            return (true, false);
        }
        let wait = debounce_window.min(deadline.saturating_duration_since(now));
        match rx.recv_timeout(wait) {
            Ok(Ok(_)) => continue,
            Ok(Err(e)) => eprintln!("Watch error: {:?}", e),
            Err(RecvTimeoutError::Timeout) => return (true, false),
            Err(RecvTimeoutError::Disconnected) => return (true, true),
        }
    }
}

/// 监听指定目录（支持多路径同时监听）
#[tauri::command]
pub fn watch_directory(
    app: AppHandle,
    state: tauri::State<'_, Mutex<WatcherState>>,
    path: String,
) -> Result<(), String> {
    let path_buf = PathBuf::from(&path);

    if !path_buf.exists() || !path_buf.is_dir() {
        return Err("Path does not exist or is not a directory".to_string());
    }

    let mut watcher_state = state.lock().map_err(|e| e.to_string())?;

    // 如果已经在监听该目录，跳过
    if let Some(entry) = watcher_state.watchers.get_mut(&path) {
        entry.references = entry.references.saturating_add(1);
        return Ok(());
    }

    // 创建新的监听器
    let (tx, rx) = std::sync::mpsc::channel::<Result<Event, notify::Error>>();

    let mut watcher = RecommendedWatcher::new(
        move |res| {
            let _ = tx.send(res);
        },
        Config::default(),
    )
    .map_err(|e| e.to_string())?;

    watcher
        .watch(&path_buf, RecursiveMode::NonRecursive)
        .map_err(|e| e.to_string())?;

    watcher_state.watchers.insert(
        path.clone(),
        WatchEntry {
            _watcher: watcher,
            references: 1,
        },
    );

    // 在后台线程处理事件，对高频批量写入做 150ms 批处理防抖（上限 500ms），避免向前端广播数千次 dir-change
    let app_handle = app.clone();
    let watched_path = path.clone();
    std::thread::spawn(move || loop {
        let (should_notify, disconnected) =
            drain_coalesced_batch(&rx, WATCHER_COALESCE_WINDOW, WATCHER_MAX_BATCH_WAIT);
        if should_notify {
            crate::cache::notify_dir_change(&app_handle, &watched_path);
        }
        if disconnected {
            return;
        }
    });

    Ok(())
}

/// 停止监听指定目录
#[tauri::command]
pub fn unwatch_directory(
    state: tauri::State<'_, Mutex<WatcherState>>,
    path: String,
) -> Result<(), String> {
    let mut watcher_state = state.lock().map_err(|e| e.to_string())?;
    if let Some(entry) = watcher_state.watchers.get_mut(&path) {
        entry.references = entry.references.saturating_sub(1);
        if entry.references == 0 {
            watcher_state.watchers.remove(&path);
        }
    }
    Ok(())
}

/// 停止所有监听（向后兼容）
#[tauri::command]
pub fn stop_watching(state: tauri::State<'_, Mutex<WatcherState>>) -> Result<(), String> {
    let mut watcher_state = state.lock().map_err(|e| e.to_string())?;
    watcher_state.watchers.clear();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{drain_coalesced_batch, WATCHER_COALESCE_WINDOW, WATCHER_MAX_BATCH_WAIT};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    #[test]
    fn watcher_coalesce_constants_match_roadmap_150ms_window() {
        assert_eq!(WATCHER_COALESCE_WINDOW, Duration::from_millis(150));
        assert!(WATCHER_MAX_BATCH_WAIT >= WATCHER_COALESCE_WINDOW);
    }

    #[test]
    fn rapid_events_coalesce_into_single_notification_and_flush_on_disconnect() {
        let (tx, rx) = mpsc::channel::<Result<(), &'static str>>();
        for _ in 0..25 {
            tx.send(Ok(())).expect("send burst event");
        }
        drop(tx);

        let (should_notify, disconnected) =
            drain_coalesced_batch(&rx, Duration::from_millis(150), Duration::from_millis(500));
        assert!(should_notify);
        assert!(disconnected);
    }

    #[test]
    fn continuous_events_flush_within_max_batch_wait_without_starving() {
        let (tx, rx) = mpsc::channel::<Result<(), &'static str>>();
        let producer = std::thread::spawn(move || {
            for _ in 0..10 {
                if tx.send(Ok(())).is_err() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(12));
            }
        });

        let start = Instant::now();
        let (should_notify, disconnected) =
            drain_coalesced_batch(&rx, Duration::from_millis(40), Duration::from_millis(75));
        let elapsed = start.elapsed();

        assert!(should_notify);
        assert!(!disconnected);
        assert!(
            elapsed < Duration::from_millis(200),
            "batch flush exceeded ceiling: {elapsed:?}"
        );
        let _ = producer.join();
    }
}
