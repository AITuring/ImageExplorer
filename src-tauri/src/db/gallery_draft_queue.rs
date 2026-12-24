//! Persistent SQLite queue for My Gallery direct R2 uploads and idempotent
//! draft submission batches (`batch_id` + per-photo upload state and order).

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryDraftBatchItemRecord {
    pub batch_id: String,
    pub position: i64,
    pub file_path: String,
    pub file_name: String,
    pub content_type: String,
    pub status: String,
    pub r2_object_key: Option<String>,
    pub public_url: Option<String>,
    pub xmp_json: String,
    pub last_error: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryDraftBatchRecord {
    pub batch_id: String,
    pub action: String,
    pub artifact_id: Option<String>,
    pub target_base_url: String,
    pub status: String,
    pub draft_response_json: Option<String>,
    pub last_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub items: Vec<GalleryDraftBatchItemRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewGalleryDraftBatchItem {
    pub position: i64,
    pub file_path: String,
    pub file_name: String,
    pub content_type: String,
    pub xmp_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewGalleryDraftBatch {
    pub batch_id: String,
    pub action: String,
    pub artifact_id: Option<String>,
    pub target_base_url: String,
    pub items: Vec<NewGalleryDraftBatchItem>,
}

pub struct GalleryDraftQueueStore {
    read_conn: Arc<Mutex<Connection>>,
    write_conn: Arc<Mutex<Connection>>,
}

fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

impl GalleryDraftQueueStore {
    pub fn new(read_conn: Arc<Mutex<Connection>>, write_conn: Arc<Mutex<Connection>>) -> Self {
        Self {
            read_conn,
            write_conn,
        }
    }

    /// Create a new draft push batch with a fixed `batch_id` (UUID), or return
    /// the existing batch unchanged if `batch_id` already exists (idempotent resume).
    pub fn create_or_resume_batch(
        &self,
        batch: &NewGalleryDraftBatch,
    ) -> Result<GalleryDraftBatchRecord, String> {
        if batch.batch_id.trim().is_empty() {
            return Err("batch_id cannot be empty".to_string());
        }
        if batch.items.is_empty() {
            return Err("Gallery draft batch must contain at least one photo".to_string());
        }

        if let Some(existing) = self.get_batch(&batch.batch_id)? {
            return Ok(existing);
        }

        let now = now_unix_secs();
        let mut conn = self.write_conn.lock().map_err(|error| error.to_string())?;
        let tx = conn.transaction().map_err(|error| error.to_string())?;

        tx.execute(
            "INSERT INTO gallery_draft_batches (
                batch_id, action, artifact_id, target_base_url, status, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?5)",
            params![
                batch.batch_id,
                batch.action,
                batch.artifact_id,
                batch.target_base_url,
                now
            ],
        )
        .map_err(|error| error.to_string())?;

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO gallery_draft_batch_items (
                        batch_id, position, file_path, file_name, content_type,
                        status, xmp_json, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?7)",
                )
                .map_err(|error| error.to_string())?;
            for item in &batch.items {
                stmt.execute(params![
                    batch.batch_id,
                    item.position,
                    item.file_path,
                    item.file_name,
                    item.content_type,
                    item.xmp_json,
                    now
                ])
                .map_err(|error| error.to_string())?;
            }
        }

        tx.commit().map_err(|error| error.to_string())?;
        drop(conn);

        self.get_batch(&batch.batch_id)?
            .ok_or_else(|| format!("Failed to reload created batch {}", batch.batch_id))
    }

    pub fn get_batch(&self, batch_id: &str) -> Result<Option<GalleryDraftBatchRecord>, String> {
        let conn = self.read_conn.lock().map_err(|error| error.to_string())?;
        let header = conn
            .query_row(
                "SELECT batch_id, action, artifact_id, target_base_url, status,
                        draft_response_json, last_error, created_at, updated_at
                 FROM gallery_draft_batches
                 WHERE batch_id = ?1",
                params![batch_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, Option<String>>(5)?,
                        row.get::<_, Option<String>>(6)?,
                        row.get::<_, i64>(7)?,
                        row.get::<_, i64>(8)?,
                    ))
                },
            )
            .optional()
            .map_err(|error| error.to_string())?;

        let Some((
            batch_id,
            action,
            artifact_id,
            target_base_url,
            status,
            draft_response_json,
            last_error,
            created_at,
            updated_at,
        )) = header
        else {
            return Ok(None);
        };

        let items = Self::read_items(&conn, &batch_id)?;
        Ok(Some(GalleryDraftBatchRecord {
            batch_id,
            action,
            artifact_id,
            target_base_url,
            status,
            draft_response_json,
            last_error,
            created_at,
            updated_at,
            items,
        }))
    }

    pub fn list_recent_batches(
        &self,
        limit: usize,
    ) -> Result<Vec<GalleryDraftBatchRecord>, String> {
        let conn = self.read_conn.lock().map_err(|error| error.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT batch_id, action, artifact_id, target_base_url, status,
                        draft_response_json, last_error, created_at, updated_at
                 FROM gallery_draft_batches
                 ORDER BY updated_at DESC
                 LIMIT ?1",
            )
            .map_err(|error| error.to_string())?;

        let rows = stmt
            .query_map(params![limit.min(100) as i64], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, i64>(7)?,
                    row.get::<_, i64>(8)?,
                ))
            })
            .map_err(|error| error.to_string())?;

        let mut batches = Vec::new();
        for row in rows {
            let (
                batch_id,
                action,
                artifact_id,
                target_base_url,
                status,
                draft_response_json,
                last_error,
                created_at,
                updated_at,
            ) = row.map_err(|error| error.to_string())?;
            let items = Self::read_items(&conn, &batch_id)?;
            batches.push(GalleryDraftBatchRecord {
                batch_id,
                action,
                artifact_id,
                target_base_url,
                status,
                draft_response_json,
                last_error,
                created_at,
                updated_at,
                items,
            });
        }

        Ok(batches)
    }

    pub fn mark_item_uploaded(
        &self,
        batch_id: &str,
        position: i64,
        r2_object_key: &str,
        public_url: &str,
    ) -> Result<(), String> {
        let now = now_unix_secs();
        let conn = self.write_conn.lock().map_err(|error| error.to_string())?;
        conn.execute(
            "UPDATE gallery_draft_batch_items
             SET status = 'uploaded', r2_object_key = ?1, public_url = ?2,
                 last_error = NULL, updated_at = ?3
             WHERE batch_id = ?4 AND position = ?5",
            params![r2_object_key, public_url, now, batch_id, position],
        )
        .map_err(|error| error.to_string())?;
        conn.execute(
            "UPDATE gallery_draft_batches SET status = 'uploading', updated_at = ?1 WHERE batch_id = ?2",
            params![now, batch_id],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn mark_item_failed(
        &self,
        batch_id: &str,
        position: i64,
        error_message: &str,
    ) -> Result<(), String> {
        let now = now_unix_secs();
        let conn = self.write_conn.lock().map_err(|error| error.to_string())?;
        conn.execute(
            "UPDATE gallery_draft_batch_items
             SET status = 'failed', last_error = ?1, updated_at = ?2
             WHERE batch_id = ?3 AND position = ?4",
            params![error_message, now, batch_id, position],
        )
        .map_err(|error| error.to_string())?;
        conn.execute(
            "UPDATE gallery_draft_batches
             SET status = 'failed', last_error = ?1, updated_at = ?2
             WHERE batch_id = ?3",
            params![error_message, now, batch_id],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn mark_batch_status(
        &self,
        batch_id: &str,
        status: &str,
        draft_response_json: Option<&str>,
        last_error: Option<&str>,
    ) -> Result<(), String> {
        let now = now_unix_secs();
        let conn = self.write_conn.lock().map_err(|error| error.to_string())?;
        conn.execute(
            "UPDATE gallery_draft_batches
             SET status = ?1, draft_response_json = COALESCE(?2, draft_response_json),
                 last_error = ?3, updated_at = ?4
             WHERE batch_id = ?5",
            params![status, draft_response_json, last_error, now, batch_id],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    }

    fn read_items(
        conn: &Connection,
        batch_id: &str,
    ) -> Result<Vec<GalleryDraftBatchItemRecord>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT batch_id, position, file_path, file_name, content_type,
                        status, r2_object_key, public_url, xmp_json, last_error, updated_at
                 FROM gallery_draft_batch_items
                 WHERE batch_id = ?1
                 ORDER BY position ASC",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map(params![batch_id], |row| {
                Ok(GalleryDraftBatchItemRecord {
                    batch_id: row.get(0)?,
                    position: row.get(1)?,
                    file_path: row.get(2)?,
                    file_name: row.get(3)?,
                    content_type: row.get(4)?,
                    status: row.get(5)?,
                    r2_object_key: row.get(6)?,
                    public_url: row.get(7)?,
                    xmp_json: row.get(8)?,
                    last_error: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })
            .map_err(|error| error.to_string())?;

        let mut items = Vec::new();
        for row in rows {
            items.push(row.map_err(|error| error.to_string())?);
        }
        Ok(items)
    }
}

#[cfg(test)]
mod tests {
    use super::{GalleryDraftQueueStore, NewGalleryDraftBatch, NewGalleryDraftBatchItem};
    use crate::db::schema;
    use rusqlite::Connection;
    use std::sync::{Arc, Mutex};

    fn in_memory_store() -> GalleryDraftQueueStore {
        let conn = Connection::open_in_memory().expect("open in-memory sqlite");
        schema::init(&conn).expect("init schema v7");
        let shared = Arc::new(Mutex::new(conn));
        GalleryDraftQueueStore::new(Arc::clone(&shared), shared)
    }

    #[test]
    fn batch_persists_order_and_resumes_idempotently_after_partial_failure() {
        let store = in_memory_store();
        let batch_id = "550e8400-e29b-41d4-a716-446655440000".to_string();
        let seed = NewGalleryDraftBatch {
            batch_id: batch_id.clone(),
            action: "create_artifact_draft".to_string(),
            artifact_id: None,
            target_base_url: "https://gallery.aituring.xyz".to_string(),
            items: vec![
                NewGalleryDraftBatchItem {
                    position: 0,
                    file_path: "/shoot/01.jpg".to_string(),
                    file_name: "01.jpg".to_string(),
                    content_type: "image/jpeg".to_string(),
                    xmp_json: "{}".to_string(),
                },
                NewGalleryDraftBatchItem {
                    position: 1,
                    file_path: "/shoot/02.jpg".to_string(),
                    file_name: "02.jpg".to_string(),
                    content_type: "image/jpeg".to_string(),
                    xmp_json: "{}".to_string(),
                },
                NewGalleryDraftBatchItem {
                    position: 2,
                    file_path: "/shoot/03.jpg".to_string(),
                    file_name: "03.jpg".to_string(),
                    content_type: "image/jpeg".to_string(),
                    xmp_json: "{}".to_string(),
                },
            ],
        };

        let created = store
            .create_or_resume_batch(&seed)
            .expect("create draft batch");
        assert_eq!(created.items.len(), 3);
        assert_eq!(created.status, "pending");

        store
            .mark_item_uploaded(&batch_id, 0, "staging/01.jpg", "https://r2.example/01.jpg")
            .expect("mark item 0 uploaded");
        store
            .mark_item_failed(&batch_id, 1, "R2 timeout")
            .expect("mark item 1 failed");

        // Resuming with the same batch_id preserves item 0's uploaded URL and order.
        let resumed = store
            .create_or_resume_batch(&seed)
            .expect("resume existing batch");
        assert_eq!(resumed.batch_id, batch_id);
        assert_eq!(resumed.items[0].status, "uploaded");
        assert_eq!(
            resumed.items[0].public_url.as_deref(),
            Some("https://r2.example/01.jpg")
        );
        assert_eq!(resumed.items[1].status, "failed");
        assert_eq!(resumed.items[2].status, "pending");

        // Completing remaining items and marking submitted
        store
            .mark_item_uploaded(&batch_id, 1, "staging/02.jpg", "https://r2.example/02.jpg")
            .expect("mark item 1 uploaded");
        store
            .mark_item_uploaded(&batch_id, 2, "staging/03.jpg", "https://r2.example/03.jpg")
            .expect("mark item 2 uploaded");
        store
            .mark_batch_status(&batch_id, "submitted", Some(r#"{"draft_id":"d-42"}"#), None)
            .expect("mark batch submitted");

        let final_batch = store
            .get_batch(&batch_id)
            .expect("load final batch")
            .expect("batch should exist");
        assert_eq!(final_batch.status, "submitted");
        assert_eq!(
            final_batch.draft_response_json.as_deref(),
            Some(r#"{"draft_id":"d-42"}"#)
        );
    }
}
