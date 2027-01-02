use jiff::{SignedDuration, Timestamp};
use jiff_sqlx::ToSqlx;
use rand::distr::Alphanumeric;
use rand::RngExt;
use sqlx::FromRow;
use tokio::sync::mpsc;
use tracing::{info, warn};

use crate::storage::{self, BlobHeaderV1};
use crate::Config;
use common::auth::{hashing, HashError};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/// After this many days the bucket lifecycle policy has already deleted the S3
/// object, so the DB row can be committed without a successful S3 delete.
const S3_BUCKET_TTL_DAYS: i64 = 30;

// ---------------------------------------------------------------------------
// Key helpers
// ---------------------------------------------------------------------------

/// Generate a new random key of `n_chars`, without the characters that are easy
/// to misread.
fn gen_key(n_chars: usize) -> String {
    rand::rng()
        .sample_iter(Alphanumeric)
        .map(|c| (c as char).to_ascii_lowercase())
        .filter(|c| !matches!(*c, 'l' | '1' | 'i' | 'o' | '0'))
        .take(n_chars)
        .collect::<String>()
}

/// Create a new paste.key, making sure it isn't already in use
async fn get_new_key(pool: &common::db::DbPool) -> anyhow::Result<String> {
    let mut n_chars = 5;
    let mut new_key = gen_key(n_chars);
    while Paste::exists(pool, &new_key).await? {
        n_chars += 1;
        new_key = gen_key(n_chars);
    }
    Ok(new_key)
}

/// Encrypt a paste's text for the row that `aad` is made from, with the user's
/// key or else the server's.
async fn encrypt(
    content: &str,
    user_key: Option<&str>,
    config: &Config,
    aad: [u8; 4],
) -> anyhow::Result<(BlobHeaderV1, Vec<u8>)> {
    let Some(user_key) = user_key else {
        return BlobHeaderV1::encrypt(
            content.as_bytes(),
            config.signing_key.as_bytes(),
            None,
            config.encryption_key.as_key_ref(),
            &aad,
        );
    };
    let (content, user_key) = (content.to_string(), user_key.to_string());
    let config = config.clone();
    hashing(move || {
        BlobHeaderV1::encrypt(
            content.as_bytes(),
            config.signing_key.as_bytes(),
            Some(user_key.as_bytes()),
            config.encryption_key.as_key_ref(),
            &aad,
        )
    })
    .await
    .map_err(|e| anyhow::anyhow!("hashing a key: {e:?}"))?
}

// ---------------------------------------------------------------------------
// Internal DB row (no content column — content lives in S3)
// ---------------------------------------------------------------------------

#[derive(Debug, FromRow)]
struct PasteRow {
    pub id: i32,
    pub key: String,
    pub storage_uri: String,
    pub content_type: String,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub date_created: jiff::Timestamp,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub date_viewed: jiff::Timestamp,
    #[sqlx(try_from = "common::sql_time::NullableTimestamp")]
    pub exp_date: Option<jiff::Timestamp>,
    /// Populated by the sweeper when a paste is enqueued for deletion.
    /// Only materialised here so that `FromRow` doesn't error on the column;
    /// the value is not used in application logic.
    #[allow(dead_code)]
    #[sqlx(try_from = "common::sql_time::NullableTimestamp")]
    pub date_queued: Option<jiff::Timestamp>,
}

impl PasteRow {
    /// When the paste expires: after its own ttl, or once it is as old as the
    /// bucket keeps its text, whichever is sooner.
    fn expires(&self, config: &Config) -> Timestamp {
        let oldest = self
            .date_created
            .checked_add(SignedDuration::from_secs(config.max_paste_age_seconds))
            .unwrap_or(Timestamp::MAX);
        self.exp_date.map_or(oldest, |at| at.min(oldest))
    }
}

// ---------------------------------------------------------------------------
// Public structs
// ---------------------------------------------------------------------------

pub struct NewPaste {
    pub content: String,
    pub content_type: String,
}

impl NewPaste {
    /// Insert a new paste.
    ///
    /// Content is **always** encrypted before being written to S3:
    /// - If `user_encryption_key` is `Some`, the user's password is used
    ///   (PBKDF2-HMAC-SHA512 key derivation + fresh salt stored in the blob).
    /// - Otherwise the server's `config.encryption_key` is used directly
    ///   (SHA-256 of the config value → 32-byte AES key, no extra salt).
    ///
    /// The database row ID is included as AES-GCM Additional Authenticated
    /// Data (AAD) so the ciphertext is cryptographically bound to this row.
    pub async fn insert(
        self,
        pool: &common::db::DbPool,
        s3: &aws_sdk_s3::Client,
        config: &Config,
        ttl_seconds: Option<u32>,
        user_encryption_key: Option<&str>,
    ) -> anyhow::Result<Paste> {
        let key = get_new_key(pool).await?;

        // The row's id is the AAD (as big-endian bytes), so it is taken first:
        // encrypting with a user's key is slow, and holds no connection this way.
        let id: i32 =
            sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('pastes', 'id'))::int4")
                .fetch_one(pool)
                .await?;
        let (header, ciphertext) =
            encrypt(&self.content, user_encryption_key, config, id.to_be_bytes()).await?;
        let blob = storage::encode_blob(&header, &ciphertext)?;

        let now = Timestamp::now();
        let exp_date = ttl_seconds.map(|secs| now + SignedDuration::from_secs(secs.into()));

        // Open a transaction.  It auto-rolls back on drop if not committed.
        let mut tx = pool.begin().await?;

        // Insert the DB row first, which makes sure that the key, and so the
        // object, is this paste's alone.  The row is not visible to other
        // readers until we commit (after S3 succeeds).
        let row = sqlx::query_as::<_, PasteRow>(
            "INSERT INTO pastes (id, key, storage_uri, content_type, date_created, date_viewed, exp_date)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id, key, storage_uri, content_type, date_created, date_viewed, exp_date, date_queued",
        )
        .bind(id)
        .bind(&key)
        .bind(&key) // storage_uri == paste key
        .bind(&self.content_type)
        .bind(now.to_sqlx())
        .bind(now.to_sqlx())
        .bind(exp_date.map(ToSqlx::to_sqlx))
        .fetch_one(&mut *tx)
        .await?;

        // Upload to S3.  On failure the transaction is dropped and auto-rolled
        // back, so no DB row is committed.
        storage::put_object(s3, &config.s3_bucket, &row.storage_uri, blob).await?;

        // S3 succeeded — commit the DB row.
        tx.commit().await?;

        Ok(Paste {
            id: row.id,
            expires: row.expires(config),
            key: row.key,
            content: self.content,
            content_type: row.content_type,
            date_created: row.date_created,
            date_viewed: row.date_viewed,
        })
    }
}

#[derive(Debug)]
pub struct Paste {
    pub id: i32,
    pub key: String,
    pub content: String,
    pub content_type: String,
    pub date_created: Timestamp,
    pub date_viewed: Timestamp,
    /// When it stops being readable.
    pub expires: Timestamp,
}

/// Why a paste can't be read.
#[derive(Debug)]
pub enum ReadError {
    /// There is no such paste, or it has expired.
    Missing,
    /// It was saved with a key, and none was given.
    KeyNeeded,
    /// The key given doesn't open it.
    WrongKey,
    /// This address tried keys too often.
    TooMany,
    /// Too many keys are being tried to get to this one.
    Busy,
    /// The database, the store, or what it holds is at fault.
    Failed(anyhow::Error),
}

impl<E: Into<anyhow::Error>> From<E> for ReadError {
    fn from(e: E) -> Self {
        Self::Failed(e.into())
    }
}

/// A paste that has been identified for deletion and queued to the deletion
/// worker via the [`Paste::queue_outdated_for_deletion`] channel.
pub struct DeletionRequest {
    pub id: i32,
    pub storage_uri: String,
    /// When the paste was first created; used to decide whether the S3
    /// bucket lifecycle policy has already cleaned up the object.
    pub date_created: Timestamp,
}

impl Paste {
    pub async fn exists(pool: &common::db::DbPool, key: &str) -> anyhow::Result<bool> {
        let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pastes WHERE key = $1)")
            .bind(key)
            .fetch_one(pool)
            .await?;
        Ok(exists)
    }

    /// Query the DB for pastes that are expired, or were created before
    /// `max_cutoff`, and enqueue each one on `deletion_tx` for the deletion
    /// worker to process.
    ///
    /// The DB rows are **not** deleted here; deletion happens transactionally
    /// in [`Paste::attempt_deletion`] after the corresponding S3 object is
    /// confirmed removed.  Returns the number of pastes enqueued.
    ///
    /// To avoid continuously re-queuing the same paste while the deletion
    /// worker is catching up, rows whose `date_queued` is less than one hour
    /// ago are skipped.  `date_queued` is stamped atomically by this query so
    /// concurrent sweeper instances cannot double-queue the same row.
    pub async fn queue_outdated_for_deletion(
        pool: &common::db::DbPool,
        deletion_tx: &mpsc::Sender<DeletionRequest>,
        max_cutoff: Timestamp,
        now: Timestamp,
    ) -> anyhow::Result<u64> {
        #[derive(FromRow)]
        struct OutdatedRow {
            id: i32,
            storage_uri: String,
            #[sqlx(try_from = "jiff_sqlx::Timestamp")]
            date_created: jiff::Timestamp,
        }

        // Atomically stamp date_queued = now() on all qualifying rows and
        // return them.  Rows that were queued within the last hour are excluded
        // so the deletion worker has time to process them before they appear
        // again.
        let rows: Vec<OutdatedRow> = sqlx::query_as(
            "UPDATE pastes
             SET date_queued = $3
             WHERE id IN (
                 SELECT id FROM pastes
                 WHERE
                     ((exp_date IS NOT NULL AND exp_date < $1) OR date_created < $2)
                     AND (date_queued IS NULL OR date_queued < $3 - INTERVAL '1 hour')
             )
             RETURNING id, storage_uri, date_created",
        )
        .bind(now.to_sqlx())
        .bind(max_cutoff.to_sqlx())
        .bind(now.to_sqlx())
        .fetch_all(pool)
        .await?;

        let count = rows.len() as u64;

        for row in rows {
            let req = DeletionRequest {
                id: row.id,
                storage_uri: row.storage_uri,
                date_created: row.date_created,
            };
            if let Err(e) = deletion_tx.try_send(req) {
                let id = e.into_inner().id;
                warn!("Deletion queue full, skipping paste id={id}");
            }
        }

        Ok(count)
    }

    /// Atomically delete one paste from both the DB and S3.
    ///
    /// Opens a DB transaction, deletes the row, then attempts the S3 delete.
    ///
    /// | S3 outcome | Transaction |
    /// |---|---|
    /// | Success, or already gone | Commit |
    /// | Other error, paste ≥ 30 days old | Commit (bucket TTL cleaned S3) |
    /// | Other error, paste < 30 days old | Rollback (retry on next sweep) |
    ///
    /// If the DB row is already gone (a previous attempt succeeded), the
    /// function returns `Ok(())` immediately.
    pub async fn attempt_deletion(
        pool: &common::db::DbPool,
        s3: &aws_sdk_s3::Client,
        config: &Config,
        req: &DeletionRequest,
    ) -> anyhow::Result<()> {
        let mut tx = pool.begin().await?;

        let rows_affected = sqlx::query("DELETE FROM pastes WHERE id = $1")
            .bind(req.id)
            .execute(&mut *tx)
            .await?
            .rows_affected();

        if rows_affected == 0 {
            // Row was already deleted by a previous successful attempt.
            // Let the transaction drop (auto-rollback; harmless no-op).
            return Ok(());
        }

        // Attempt S3 deletion.
        match storage::delete_object(s3, &config.s3_bucket, &req.storage_uri).await {
            Ok(_) => {
                tx.commit().await?;
                Ok(())
            }
            Err(e) => {
                let age_days = Timestamp::now().duration_since(req.date_created).as_hours() / 24;
                if age_days >= S3_BUCKET_TTL_DAYS {
                    // The bucket lifecycle policy has already removed the
                    // object, so we can commit even without an S3 success.
                    info!(
                        "S3 deletion failed for paste id={} (age={age_days}d ≥ {S3_BUCKET_TTL_DAYS}d TTL); \
                         committing DB deletion: {e}",
                        req.id
                    );
                    tx.commit().await?;
                    Ok(())
                } else {
                    // Transient S3 error — roll back so the sweeper retries.
                    warn!(
                        "S3 deletion failed for paste id={}, rolling back for retry: {e}",
                        req.id
                    );
                    tx.rollback().await?;
                    Err(anyhow::anyhow!(
                        "S3 deletion failed for paste id={}: {e}",
                        req.id
                    ))
                }
            }
        }
    }

    /// Update `date_viewed`, fetch from S3, decrypt, verify signature, and return.
    ///
    /// `user_enc_key` is the user-supplied password, required only when the
    /// paste was stored with user-key encryption (i.e. the blob header has a salt).
    pub async fn touch_and_get(
        pool: &common::db::DbPool,
        s3: &aws_sdk_s3::Client,
        config: &Config,
        key: &str,
        user_enc_key: Option<&str>,
    ) -> Result<Self, ReadError> {
        let row = sqlx::query_as::<_, PasteRow>(
            "UPDATE pastes SET date_viewed = $1 WHERE key = $2
             RETURNING id, key, storage_uri, content_type, date_created, date_viewed, exp_date, date_queued",
        )
        .bind(Timestamp::now().to_sqlx())
        .bind(key)
        .fetch_optional(pool)
        .await?
        .ok_or(ReadError::Missing)?;

        // Expiry check — route through attempt_deletion for transactional cleanup.
        let expires = row.expires(config);
        if expires <= Timestamp::now() {
            let req = DeletionRequest {
                id: row.id,
                storage_uri: row.storage_uri.clone(),
                date_created: row.date_created,
            };
            if let Err(e) = Paste::attempt_deletion(pool, s3, config, &req).await {
                warn!("Failed to clean up expired paste id={}: {e}", req.id);
            }
            return Err(ReadError::Missing);
        }

        // Fetch blob from S3 and parse header. The bucket's own expiry can be
        // ahead of the row's.
        let blob = storage::get_object(s3, &config.s3_bucket, &row.storage_uri)
            .await?
            .ok_or(ReadError::Missing)?;
        let (header, ciphertext) = storage::decode_blob(&blob)?;
        let sig = header.sig().to_string();

        // AAD must match what was used during encryption.
        let aad = row.id.to_be_bytes();

        // Decrypt — the header version drives the decryption logic.
        let plaintext_bytes = if header.needs_user_key() {
            let user_key = user_enc_key.ok_or(ReadError::KeyNeeded)?.to_string();
            hashing(move || header.decrypt(&ciphertext, Some(user_key.as_bytes()), &[], &aad))
                .await
                .map_err(|e| match e {
                    HashError::Busy => ReadError::Busy,
                    HashError::Failed => ReadError::Failed(anyhow::anyhow!("hashing a key")),
                })?
                .map_err(|_| ReadError::WrongKey)?
        } else {
            header.decrypt(
                &ciphertext,
                None,
                &[config.encryption_key.as_key_ref()],
                &aad,
            )?
        };

        let content =
            String::from_utf8(plaintext_bytes).map_err(|e| anyhow::anyhow!("utf8: {e}"))?;

        // Verify HMAC signature from the blob header.
        if !common::crypto::hmac_verify(&content, &sig, config.signing_key.as_bytes()) {
            return Err(ReadError::Failed(anyhow::anyhow!("wrong signature")));
        }

        Ok(Paste {
            id: row.id,
            key: row.key,
            content,
            content_type: row.content_type,
            date_created: row.date_created,
            date_viewed: row.date_viewed,
            expires,
        })
    }
}

/// The types a paste can have in the editor, each one an Ace mode.
pub static CONTENT_TYPES: &[&str] = &[
    "text",
    "abap",
    "abc",
    "actionscript",
    "ada",
    "alda",
    "apache_conf",
    "apex",
    "applescript",
    "aql",
    "asciidoc",
    "asl",
    "assembly_arm32",
    "assembly_x86",
    "astro",
    "autohotkey",
    "basic",
    "batchfile",
    "bibtex",
    "c9search",
    "c_cpp",
    "cedar",
    "cedarschema",
    "cirru",
    "clojure",
    "clue",
    "cobol",
    "coffee",
    "coldfusion",
    "crystal",
    "csharp",
    "csound_document",
    "csound_orchestra",
    "csound_score",
    "csp",
    "css",
    "csv",
    "curly",
    "cuttlefish",
    "d",
    "dart",
    "diff",
    "django",
    "dockerfile",
    "dot",
    "drools",
    "edifact",
    "eiffel",
    "ejs",
    "elixir",
    "elm",
    "erlang",
    "flix",
    "forth",
    "fortran",
    "fsharp",
    "fsl",
    "ftl",
    "gcode",
    "gdresource",
    "gdscript",
    "gdshader",
    "gherkin",
    "gitignore",
    "glsl",
    "gobstones",
    "golang",
    "graphqlschema",
    "groovy",
    "groq",
    "haml",
    "handlebars",
    "haskell",
    "haskell_cabal",
    "haxe",
    "hjson",
    "html",
    "html_elixir",
    "html_ruby",
    "ini",
    "io",
    "ion",
    "jack",
    "jade",
    "java",
    "javascript",
    "jexl",
    "json",
    "json5",
    "jsoniq",
    "jsp",
    "jssm",
    "jsx",
    "julia",
    "kotlin",
    "latex",
    "latte",
    "less",
    "liquid",
    "lisp",
    "livescript",
    "logiql",
    "logtalk",
    "lsl",
    "lua",
    "luapage",
    "lucene",
    "makefile",
    "mariadb",
    "markdown",
    "mask",
    "matlab",
    "maze",
    "mediawiki",
    "mel",
    "mips",
    "mixal",
    "mushcode",
    "mysql",
    "nasal",
    "nginx",
    "nim",
    "nix",
    "nsis",
    "nunjucks",
    "objectivec",
    "ocaml",
    "odin",
    "partiql",
    "pascal",
    "perl",
    "pgsql",
    "php",
    "php_laravel_blade",
    "pig",
    "plsql",
    "powershell",
    "praat",
    "prisma",
    "prolog",
    "properties",
    "protobuf",
    "prql",
    "puppet",
    "python",
    "qml",
    "r",
    "raku",
    "razor",
    "rdoc",
    "red",
    "redshift",
    "rhtml",
    "robot",
    "rst",
    "ruby",
    "rust",
    "sac",
    "sass",
    "scad",
    "scala",
    "scheme",
    "scrypt",
    "scss",
    "sh",
    "sjs",
    "slim",
    "smarty",
    "smithy",
    "snippets",
    "soy_template",
    "space",
    "sparql",
    "sql",
    "sqlserver",
    "stylus",
    "svg",
    "swift",
    "tcl",
    "terraform",
    "tex",
    "textile",
    "toml",
    "tsv",
    "tsx",
    "turtle",
    "twig",
    "typescript",
    "vala",
    "vbscript",
    "velocity",
    "verilog",
    "vhdl",
    "visualforce",
    "vue",
    "wollok",
    "xml",
    "xquery",
    "yaml",
    "zeek",
    "zig",
];

#[cfg(test)]
mod tests {
    use super::*;

    const AMBIGUOUS: &[char] = &['l', '1', 'i', 'o', '0'];

    #[test]
    fn test_gen_key_contains_no_ambiguous_chars() {
        for _ in 0..200 {
            let key = gen_key(20);
            for ch in key.chars() {
                assert!(
                    !AMBIGUOUS.contains(&ch),
                    "gen_key produced ambiguous char '{}' in key {:?}",
                    ch,
                    key
                );
            }
        }
    }

    #[test]
    fn test_gen_key_is_lowercase() {
        for _ in 0..100 {
            let key = gen_key(20);
            assert_eq!(
                key,
                key.to_lowercase(),
                "gen_key should produce only lowercase characters"
            );
        }
    }

    #[test]
    fn test_gen_key_has_every_character_asked_for() {
        for _ in 0..200 {
            assert_eq!(gen_key(5).len(), 5);
        }
    }

    #[test]
    fn test_gen_key_alphanumeric() {
        for _ in 0..50 {
            let key = gen_key(30);
            for ch in key.chars() {
                assert!(
                    ch.is_alphanumeric(),
                    "gen_key produced non-alphanumeric char '{}'",
                    ch
                );
            }
        }
    }

    #[test]
    fn test_hmac_sign_and_verify_roundtrip() {
        let content = "hello, world!";
        let key = b"test-signing-key-32-bytes-padding";
        let sig = common::crypto::hmac_sign(content, key);
        assert!(
            common::crypto::hmac_verify(content, &sig, key),
            "hmac_verify should return true for valid signature"
        );
    }

    #[test]
    fn test_hmac_verify_fails_with_wrong_content() {
        let key = b"test-signing-key-32-bytes-padding";
        let sig = common::crypto::hmac_sign("original", key);
        assert!(
            !common::crypto::hmac_verify("tampered", &sig, key),
            "hmac_verify should return false when content has been changed"
        );
    }

    #[test]
    fn test_hmac_verify_fails_with_wrong_key() {
        let content = "some content";
        let sig = common::crypto::hmac_sign(content, b"key-one-32-bytes-padding-padding");
        assert!(
            !common::crypto::hmac_verify(content, &sig, b"key-two-32-bytes-padding-padding"),
            "hmac_verify should return false when signing key differs"
        );
    }

    #[test]
    fn test_encrypt_decrypt_with_password_roundtrip() {
        let plaintext = b"super secret message";
        let password = b"user-password";
        let enc = common::crypto::encrypt_with_pw(plaintext, password)
            .expect("encryption should succeed");
        let dec =
            common::crypto::decrypt_with_pw(&enc, password).expect("decryption should succeed");
        assert_eq!(
            dec, plaintext,
            "decrypted bytes should match original plaintext"
        );
    }

    #[test]
    fn test_decrypt_with_wrong_password_fails() {
        let plaintext = b"another secret";
        let enc = common::crypto::encrypt_with_pw(plaintext, b"correct-password")
            .expect("encryption should succeed");
        let result = common::crypto::decrypt_with_pw(&enc, b"wrong-password");
        assert!(
            result.is_err(),
            "decryption with wrong password should fail"
        );
    }

    #[test]
    fn test_pwenc_encode_decode_roundtrip() {
        let plaintext = b"encode decode test";
        let enc =
            common::crypto::encrypt_with_pw(plaintext, b"pw").expect("encryption should succeed");
        let encoded = enc.encode();
        let decoded = common::crypto::Encrypted::decode(&encoded).expect("decode should succeed");
        let dec =
            common::crypto::decrypt_with_pw(&decoded, b"pw").expect("decryption should succeed");
        assert_eq!(dec, plaintext);
    }

    #[test]
    fn test_encrypt_with_aad_roundtrip() {
        let key_bytes = common::crypto::sha256(b"some-config-key");
        let key = common::crypto::KeyRef {
            id: "default",
            key: &key_bytes,
        };
        let plaintext = b"content with aad";
        let aad = 42i32.to_be_bytes();
        let enc = common::crypto::encrypt_with_aad(plaintext, key, &aad)
            .expect("encryption should succeed");
        let dec = common::crypto::decrypt_with_aad(&enc, &[key], &aad)
            .expect("decryption should succeed");
        assert_eq!(dec, plaintext);
    }

    #[test]
    fn test_encrypt_with_aad_wrong_aad_fails() {
        let key_bytes = common::crypto::sha256(b"some-config-key");
        let key = common::crypto::KeyRef {
            id: "default",
            key: &key_bytes,
        };
        let plaintext = b"content with aad";
        let enc = common::crypto::encrypt_with_aad(plaintext, key, &1i32.to_be_bytes())
            .expect("encryption should succeed");
        // Different AAD — decryption must fail
        let result = common::crypto::decrypt_with_aad(&enc, &[key], &2i32.to_be_bytes());
        assert!(result.is_err(), "wrong AAD should cause decryption failure");
    }

    #[test]
    fn test_encrypt_with_pw_aad_roundtrip() {
        let plaintext = b"user encrypted with aad";
        let password = b"hunter2";
        let aad = 7i32.to_be_bytes();
        let enc = common::crypto::encrypt_with_pw_aad(plaintext, password, &aad)
            .expect("encryption should succeed");
        let dec = common::crypto::decrypt_with_pw_aad(&enc, password, &aad)
            .expect("decryption should succeed");
        assert_eq!(dec, plaintext);
    }

    #[test]
    fn test_content_types_are_ace_modes_and_listed_once() {
        assert_eq!(CONTENT_TYPES[0], "text", "the editor starts on the first");
        let modes = concat!(env!("CARGO_MANIFEST_DIR"), "/assets/static/js/ace-editor");
        for (i, t) in CONTENT_TYPES.iter().enumerate() {
            let mode = std::path::Path::new(modes).join(format!("mode-{t}.js"));
            assert!(mode.exists(), "ace has no {t} mode");
            assert!(!CONTENT_TYPES[..i].contains(t), "{t} is listed twice");
        }
    }
}
