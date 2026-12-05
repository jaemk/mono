//! Uploaded recordings (TACCT-21, TACCT-22): a WAV checked here, its audio
//! in S3 under a random key, and a row with what the page lists.

use crate::accounts::Account;
use crate::error::{ApiError, Result};
use crate::{data, State};
use anyhow::anyhow;
use aws_sdk_s3::primitives::ByteStream;
use axum::http::StatusCode;
use serde_json::{json, Value};
use sqlx::Row;

/// The largest recording body taken (TACCT-21).
pub const MAX_BYTES: usize = 16_000_000;
/// The longest recording taken, in seconds.
pub const MAX_SECS: f64 = 60.0;
/// Recordings one account holds at most.
pub const MAX_RECORDINGS: i64 = 200;
const MAX_NAME_CHARS: usize = 100;
const DEFAULT_NAME: &str = "recording.wav";

/// What a WAV header says about its audio.
#[derive(Debug, PartialEq)]
pub struct WavInfo {
    pub sample_rate: u32,
    pub channels: u16,
    pub bits: u16,
    pub secs: f64,
}

/// Read a WAV's header: RIFF/WAVE with a `fmt ` chunk before its `data`,
/// mono or stereo, 16-bit PCM or 32-bit float, 8-192 kHz, and a data chunk
/// that fits in the body.
pub fn parse_wav(b: &[u8]) -> std::result::Result<WavInfo, &'static str> {
    if b.len() < 12 || &b[0..4] != b"RIFF" || &b[8..12] != b"WAVE" {
        return Err("not a wav file");
    }
    let u16_at = |at: usize| u16::from_le_bytes([b[at], b[at + 1]]);
    let u32_at = |at: usize| u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]]);
    let mut fmt: Option<(u16, u16, u32, u16)> = None;
    let mut at = 12;
    while at + 8 <= b.len() {
        let id = &b[at..at + 4];
        let size = u32_at(at + 4) as usize;
        let body = at + 8;
        if id == b"fmt " {
            if size < 16 || body + 16 > b.len() {
                return Err("a short wav format chunk");
            }
            fmt = Some((
                u16_at(body),
                u16_at(body + 2),
                u32_at(body + 4),
                u16_at(body + 14),
            ));
        } else if id == b"data" {
            let (format, channels, sample_rate, bits) =
                fmt.ok_or("a wav data chunk before its format")?;
            match (format, bits) {
                (1, 16) | (3, 32) => {}
                _ => return Err("only 16-bit pcm or 32-bit float wav"),
            }
            if !(1..=2).contains(&channels) {
                return Err("only mono or stereo wav");
            }
            if !(8_000..=192_000).contains(&sample_rate) {
                return Err("a wav sample rate outside 8-192 kHz");
            }
            if size == 0 || body + size > b.len() {
                return Err("a wav data chunk that doesn't fit the file");
            }
            let frame = usize::from(channels) * usize::from(bits / 8);
            let secs = (size / frame) as f64 / f64::from(sample_rate);
            return Ok(WavInfo {
                sample_rate,
                channels,
                bits,
                secs,
            });
        }
        // chunks are padded to an even length
        at = body.saturating_add(size).saturating_add(size & 1);
    }
    Err("a wav file without audio")
}

/// A recording's name as stored: trimmed, without control characters or
/// path separators, cut to 100 characters, `recording.wav` when empty.
pub fn clean_name(raw: Option<&str>) -> String {
    let name: String = raw
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control() && *c != '/' && *c != '\\')
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_NAME_CHARS)
        .collect();
    if name.is_empty() {
        DEFAULT_NAME.to_string()
    } else {
        name
    }
}

/// The name for a download's `Content-Disposition`: plain ascii only, so
/// the header needs no escaping.
pub fn download_name(name: &str) -> String {
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "._- ".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    if safe.to_ascii_lowercase().ends_with(".wav") {
        safe
    } else {
        format!("{safe}.wav")
    }
}

fn recording_json(row: &sqlx::postgres::PgRow) -> Value {
    json!({
        "id": row.get::<i64, _>("id"),
        "name": row.get::<String, _>("name"),
        "bytes": row.get::<i32, _>("bytes"),
        "secs": row.get::<f64, _>("secs"),
        "sample_rate": row.get::<i32, _>("sample_rate"),
        "watch": row.get::<Option<i64>, _>("watch_id"),
        "created": row.get::<chrono::DateTime<chrono::Utc>, _>("created"),
    })
}

const COLS: &str = "id, name, bytes, secs, sample_rate, watch_id, created";

/// The account's recordings, newest first, and whether it may upload more
/// (TACCT-22).
pub async fn list(state: &State, account: &Account) -> Result<Value> {
    let rows = sqlx::query(&format!(
        "SELECT {COLS} FROM recordings WHERE account_id = $1 ORDER BY created DESC, id DESC"
    ))
    .bind(account.id)
    .fetch_all(&state.db)
    .await?;
    Ok(json!({
        "allowed": account.recordings,
        "recordings": rows.iter().map(recording_json).collect::<Vec<_>>(),
    }))
}

fn full() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "full",
        format!("an account holds at most {MAX_RECORDINGS} recordings"),
    )
}

/// `403 not_allowed` for an account without the allowance (TACCT-21).
pub fn check_allowed(account: &Account) -> Result<()> {
    if account.recordings {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::FORBIDDEN,
        "not_allowed",
        "recording uploads are not enabled for this account",
    ))
}

pub fn too_large() -> ApiError {
    ApiError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        "too_large",
        format!("a recording is at most {} MB", MAX_BYTES / 1_000_000),
    )
}

/// Store an uploaded recording (TACCT-21).
pub async fn upload(
    state: &State,
    account: &Account,
    name: Option<&str>,
    watch: Option<i64>,
    body: &[u8],
) -> Result<Value> {
    check_allowed(account)?;
    if body.len() > MAX_BYTES {
        return Err(too_large());
    }
    let info = parse_wav(body).map_err(ApiError::invalid)?;
    if info.secs > MAX_SECS {
        return Err(ApiError::invalid(format!(
            "a recording is at most {MAX_SECS} s"
        )));
    }
    if let Some(w) = watch {
        if !data::owns_watch(&state.db, account, w).await? {
            return Err(ApiError::not_found("watch"));
        }
    }
    let held: i64 = sqlx::query_scalar("SELECT count(*) FROM recordings WHERE account_id = $1")
        .bind(account.id)
        .fetch_one(&state.db)
        .await?;
    if held >= MAX_RECORDINGS {
        return Err(full());
    }
    let key = new_key(account.id).map_err(|_| ApiError::internal("recording key"))?;
    put_object(state, &key, body.to_vec()).await.map_err(|e| {
        tracing::error!("tick recording upload error: {e}");
        ApiError::internal("recording storage")
    })?;
    let row = sqlx::query(&format!(
        "INSERT INTO recordings (account_id, watch_id, name, s3_key, bytes, sample_rate, secs)
         SELECT $1, $2, $3, $4, $5, $6, $7
         WHERE (SELECT count(*) FROM recordings WHERE account_id = $1) < $8
         RETURNING {COLS}"
    ))
    .bind(account.id)
    .bind(watch)
    .bind(clean_name(name))
    .bind(&key)
    .bind(body.len() as i32)
    .bind(info.sample_rate as i32)
    .bind(info.secs)
    .bind(MAX_RECORDINGS)
    .fetch_optional(&state.db)
    .await;
    match row {
        Ok(Some(row)) => Ok(recording_json(&row)),
        // the audio is in, but its row is not: take the audio out again
        other => {
            delete_best_effort(state, std::slice::from_ref(&key)).await;
            match other {
                Ok(_) => Err(full()),
                Err(e) => Err(e.into()),
            }
        }
    }
}

/// One of the account's recordings: its name and audio (TACCT-22).
pub async fn download(state: &State, account: &Account, id: i64) -> Result<(String, Vec<u8>)> {
    let row = sqlx::query("SELECT name, s3_key FROM recordings WHERE id = $1 AND account_id = $2")
        .bind(id)
        .bind(account.id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| ApiError::not_found("recording"))?;
    let key: String = row.get("s3_key");
    let bytes = get_object(state, &key).await.map_err(|e| {
        tracing::error!("tick recording download error: {e}");
        ApiError::internal("recording storage")
    })?;
    Ok((row.get("name"), bytes))
}

/// Delete one of the account's recordings and its audio (TACCT-22).
pub async fn delete(state: &State, account: &Account, id: i64) -> Result<()> {
    let key: Option<String> = sqlx::query_scalar(
        "DELETE FROM recordings WHERE id = $1 AND account_id = $2 RETURNING s3_key",
    )
    .bind(id)
    .bind(account.id)
    .fetch_optional(&state.db)
    .await?;
    let key = key.ok_or_else(|| ApiError::not_found("recording"))?;
    delete_best_effort(state, &[key]).await;
    Ok(())
}

/// A fresh random object key for one of `account`'s recordings.
pub fn new_key(account: i64) -> common::Result<String> {
    let rand = common::crypto::rand_bytes(16)?;
    Ok(format!("recordings/{account}/{}", hex::encode(rand)))
}

async fn put_object(state: &State, key: &str, data: Vec<u8>) -> anyhow::Result<()> {
    state
        .s3
        .put_object()
        .bucket(&state.config.s3_bucket)
        .key(key)
        .content_type("audio/wav")
        .body(ByteStream::from(data))
        .send()
        .await
        .map_err(|e| anyhow!("S3 put_object error for key {key:?}: {e}"))?;
    Ok(())
}

async fn get_object(state: &State, key: &str) -> anyhow::Result<Vec<u8>> {
    let resp = state
        .s3
        .get_object()
        .bucket(&state.config.s3_bucket)
        .key(key)
        .send()
        .await
        .map_err(|e| anyhow!("S3 get_object error for key {key:?}: {e}"))?;
    let bytes = resp
        .body
        .collect()
        .await
        .map_err(|e| anyhow!("S3 read body error for key {key:?}: {e}"))?
        .into_bytes();
    Ok(bytes.to_vec())
}

/// Delete objects, logging and skipping failures: the rows are already gone.
pub async fn delete_best_effort(state: &State, keys: &[String]) {
    for key in keys {
        let sent = state
            .s3
            .delete_object()
            .bucket(&state.config.s3_bucket)
            .key(key)
            .send()
            .await;
        if let Err(e) = sent {
            tracing::warn!("failed deleting tick recording object {key}: {e}");
        }
    }
}

/// An S3 client for the configured endpoint, with credentials from the
/// standard AWS environment variables.
pub async fn create_client(endpoint_url: &str, region: &str) -> aws_sdk_s3::Client {
    let sdk_config = aws_config::defaults(aws_config::BehaviorVersion::v2026_01_12())
        .endpoint_url(endpoint_url)
        .load()
        .await;
    let s3_config = aws_sdk_s3::config::Builder::from(&sdk_config)
        .region(aws_sdk_s3::config::Region::new(region.to_owned()))
        .build();
    aws_sdk_s3::Client::from_conf(s3_config)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A wav header and `data` bytes of audio, as the page writes one.
    fn wav(format: u16, channels: u16, rate: u32, bits: u16, data: usize) -> Vec<u8> {
        let mut b = Vec::new();
        b.extend_from_slice(b"RIFF");
        b.extend_from_slice(&((36 + data) as u32).to_le_bytes());
        b.extend_from_slice(b"WAVE");
        b.extend_from_slice(b"fmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&format.to_le_bytes());
        b.extend_from_slice(&channels.to_le_bytes());
        b.extend_from_slice(&rate.to_le_bytes());
        let frame = u32::from(channels) * u32::from(bits / 8);
        b.extend_from_slice(&(rate * frame).to_le_bytes());
        b.extend_from_slice(&(frame as u16).to_le_bytes());
        b.extend_from_slice(&bits.to_le_bytes());
        // an odd-sized chunk the reader skips with its pad byte
        b.extend_from_slice(b"LIST");
        b.extend_from_slice(&3u32.to_le_bytes());
        b.extend_from_slice(&[1, 2, 3, 0]);
        b.extend_from_slice(b"data");
        b.extend_from_slice(&(data as u32).to_le_bytes());
        b.resize(b.len() + data, 0);
        b
    }

    #[test]
    fn wav_headers_are_read() {
        let info = parse_wav(&wav(3, 1, 48_000, 32, 48_000 * 4 * 2)).unwrap();
        assert_eq!(
            info,
            WavInfo {
                sample_rate: 48_000,
                channels: 1,
                bits: 32,
                secs: 2.0
            }
        );
        let info = parse_wav(&wav(1, 2, 44_100, 16, 44_100 * 4)).unwrap();
        assert_eq!(info.secs, 1.0);
        assert_eq!(info.channels, 2);
    }

    #[test]
    fn other_files_are_refused() {
        let good = wav(3, 1, 48_000, 32, 400);
        assert!(parse_wav(&good).is_ok());
        assert!(parse_wav(b"RIFF").is_err());
        assert!(parse_wav(b"not a wav file at all").is_err());
        // 24-bit, 8-bit, 64-bit float, and a format the page never writes
        for (format, bits) in [(1, 24), (1, 8), (3, 64), (2, 16)] {
            assert!(parse_wav(&wav(format, 1, 48_000, bits, 600)).is_err());
        }
        assert!(parse_wav(&wav(3, 3, 48_000, 32, 600)).is_err());
        assert!(parse_wav(&wav(3, 1, 4_000, 32, 400)).is_err());
        assert!(parse_wav(&wav(3, 1, 384_000, 32, 400)).is_err());
        assert!(parse_wav(&wav(3, 1, 48_000, 32, 0)).is_err());
        // a data chunk claiming more than the file holds
        let mut cut = good.clone();
        cut.truncate(cut.len() - 10);
        assert!(parse_wav(&cut).is_err());
        // no data chunk at all
        assert!(parse_wav(&good[..44]).is_err());
        // data before its format
        let mut early = b"RIFF\0\0\0\0WAVEdata".to_vec();
        early.extend_from_slice(&4u32.to_le_bytes());
        early.extend_from_slice(&[0; 4]);
        assert!(parse_wav(&early).is_err());
        // a format chunk too short to read
        let mut short = b"RIFF\0\0\0\0WAVEfmt ".to_vec();
        short.extend_from_slice(&8u32.to_le_bytes());
        short.extend_from_slice(&[0; 8]);
        assert!(parse_wav(&short).is_err());
        // a chunk size that runs off the end
        let mut huge = b"RIFF\0\0\0\0WAVEjunk".to_vec();
        huge.extend_from_slice(&u32::MAX.to_le_bytes());
        assert!(parse_wav(&huge).is_err());
    }

    #[test]
    fn names_are_plain_and_downloads_ascii() {
        assert_eq!(clean_name(None), "recording.wav");
        assert_eq!(clean_name(Some("  ")), "recording.wav");
        assert_eq!(clean_name(Some("../a/b\\c\u{7}.wav")), "..abc.wav");
        assert_eq!(clean_name(Some(&"x".repeat(150))).len(), 100);
        assert_eq!(download_name("tick-1-28800.wav"), "tick-1-28800.wav");
        assert_eq!(download_name("my \"watch\";.WAV"), "my _watch__.WAV");
        assert_eq!(download_name("seiko"), "seiko.wav");
        assert_eq!(download_name("é"), "_.wav");
    }

    #[test]
    fn keys_are_random_per_account() {
        let k = new_key(7).unwrap();
        assert!(k.starts_with("recordings/7/"));
        assert_eq!(k.len(), "recordings/7/".len() + 32);
        assert_ne!(k, new_key(7).unwrap());
    }
}
