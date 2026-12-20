use aes_gcm::{
    aead::{Aead, AeadCore, KeyInit, OsRng, Payload},
    Aes256Gcm, Nonce,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::path::Path;
use zeroize::Zeroizing;

pub trait WrappingKey {
    fn load(&self, root: &Path, create: bool) -> Result<Zeroizing<Vec<u8>>, String>;
}

pub struct Keychain;

#[cfg(target_os = "macos")]
impl WrappingKey for Keychain {
    fn load(&self, root: &Path, create: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        use security_framework::passwords::{get_generic_password, set_generic_password};
        let account = crate::sha256_hex(root.as_os_str().as_encoded_bytes());
        let service = "app.t2e.vault.wrapping-key";
        match get_generic_password(service, &account) {
            Ok(key) => Ok(Zeroizing::new(key)),
            Err(err) if create && err.code() == -25300 => {
                let key = random_key()?;
                set_generic_password(service, &account, &key)
                    .map_err(|_| "Keychain could not save the wrapping key.")?;
                Ok(key)
            }
            Err(_) => Err("Unlock the profile’s Keychain wrapping key and try again.".into()),
        }
    }
}

#[cfg(not(target_os = "macos"))]
impl WrappingKey for Keychain {
    fn load(&self, _: &Path, _: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        Err("Local vault storage requires macOS Keychain.".into())
    }
}

fn random_key() -> Result<Zeroizing<Vec<u8>>, String> {
    let mut bytes = Zeroizing::new(vec![0; 32]);
    getrandom::getrandom(&mut bytes).map_err(|_| "Secure random bytes unavailable.")?;
    Ok(bytes)
}

fn encrypt(key: &[u8], aad: &[u8], value: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "Invalid vault key.")?;
    let iv = Aes256Gcm::generate_nonce(&mut OsRng);
    let mut out = iv.to_vec();
    out.extend(
        cipher
            .encrypt(&iv, Payload { msg: value, aad })
            .map_err(|_| "Vault encryption failed.")?,
    );
    Ok(out)
}
fn decrypt(key: &[u8], aad: &[u8], ciphertext: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    if ciphertext.len() < 28 {
        return Err("Invalid encrypted entry.".into());
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "Invalid vault key.")?;
    let (iv, data) = ciphertext.split_at(12);
    cipher
        .decrypt(Nonce::from_slice(iv), Payload { msg: data, aad })
        .map(Zeroizing::new)
        .map_err(|_| "Unable to unlock this encrypted entry.".into())
}
fn sql(_: rusqlite::Error) -> String {
    "Could not read or persist the vault database.".into()
}

fn master(
    db: &Connection,
    root: &Path,
    provider: &impl WrappingKey,
    create: bool,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let entry: Option<Vec<u8>> = db
        .query_row("SELECT wrapped_key FROM vault_key WHERE id=1", [], |r| {
            r.get(0)
        })
        .optional()
        .map_err(sql)?;
    let wrapping = provider.load(root, create && entry.is_none())?;
    let aad = b"t2e.local-vault.master.v1";
    if let Some(wrapped) = entry {
        return decrypt(&wrapping, aad, &wrapped);
    }
    if !create {
        return Err("No vault has been initialized.".into());
    }
    let key = random_key()?;
    db.execute(
        "INSERT INTO vault_key(id,wrapped_key) VALUES(1,?1)",
        [encrypt(&wrapping, aad, &key)?],
    )
    .map_err(sql)?;
    Ok(key)
}

pub fn write_secret(
    root: &Path,
    provider: &impl WrappingKey,
    id: &str,
    secret: &[u8],
) -> Result<(), String> {
    write_secrets(root, provider, &[(id, secret)])
}

pub fn write_secrets(
    root: &Path,
    provider: &impl WrappingKey,
    entries: &[(&str, &[u8])],
) -> Result<(), String> {
    write_secrets_with(root, provider, entries, |_| Ok(()))
}
pub(crate) fn write_secrets_with(
    root: &Path,
    provider: &impl WrappingKey,
    entries: &[(&str, &[u8])],
    complete: impl FnOnce(&Connection) -> Result<(), String>,
) -> Result<(), String> {
    if entries.is_empty() {
        return Ok(());
    }
    for (id, secret) in entries {
        uuid::Uuid::parse_str(id).map_err(|_| "Invalid account reference.")?;
        if secret.is_empty() {
            return Err("Enter a secret value.".into());
        }
    }
    let mut db = crate::sqlite::open(root.join("vault.sqlite")).map_err(sql)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sql)?;
    tx.execute_batch(crate::workspace::legacy_baseline::other_files::VAULT)
        .map_err(sql)?;
    accessible(&tx)?;
    let key = master(&tx, root, provider, true)?;
    for &(id, secret) in entries {
        let encoded = encrypt(&key, id.as_bytes(), secret)?;
        tx.execute("INSERT INTO secrets(id,ciphertext) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET ciphertext=excluded.ciphertext",params![id,encoded]).map_err(sql)?;
    }
    complete(&tx)?;
    tx.commit().map_err(sql)
}

pub fn read_secret(
    root: &Path,
    provider: &impl WrappingKey,
    id: &str,
) -> Result<Zeroizing<Vec<u8>>, String> {
    read_matching(root, provider, id, None)
}
pub(super) fn read_matching(
    root: &Path,
    provider: &impl WrappingKey,
    id: &str,
    expected: Option<&[u8; 32]>,
) -> Result<Zeroizing<Vec<u8>>, String> {
    use sha2::{Digest, Sha256};
    let mut conn = crate::sqlite::open_with_flags(
        root.join("vault.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(sql)?;
    let db = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Deferred)
        .map_err(sql)?;
    accessible(&db)?;
    let key = master(&db, root, provider, false)?;
    let value: Vec<u8> = db
        .query_row("SELECT ciphertext FROM secrets WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .map_err(sql)?;
    if expected.is_some_and(|p| p != &<[u8; 32]>::from(Sha256::digest(&value))) {
        return Err("The source secret changed. Review the profile again.".into());
    }
    decrypt(&key, id.as_bytes(), &value)
}

fn locked(db: &Connection) -> Result<bool, String> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='vault_state')",
            [],
            |r| r.get(0),
        )
        .map_err(sql)?;
    if !exists {
        return Ok(false);
    }
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM vault_state WHERE id=1 AND locked=1)",
        [],
        |r| r.get(0),
    )
    .map_err(sql)
}
fn accessible(db: &Connection) -> Result<(), String> {
    if locked(db)? {
        return Err("Unlock the local vault before using its keys.".into());
    }
    Ok(())
}
pub fn status(root: &Path) -> Result<serde_json::Value, String> {
    let path = root.join("vault.sqlite");
    if !path
        .try_exists()
        .map_err(|_| "Could not inspect the local vault")?
    {
        return Ok(serde_json::json!({"initialized":false,"locked":false,"count":0}));
    }
    let db = crate::sqlite::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(sql)?;
    let initialized: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM vault_key WHERE id=1)",
            [],
            |r| r.get(0),
        )
        .map_err(sql)?;
    let count: i64 = db
        .query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0))
        .map_err(sql)?;
    Ok(serde_json::json!({"initialized":initialized,"locked":locked(&db)?,"count":count}))
}
pub fn control(
    root: &Path,
    provider: &impl WrappingKey,
    action: &str,
) -> Result<serde_json::Value, String> {
    if action == "status" {
        return status(root);
    }
    if !matches!(action, "initialize" | "lock" | "unlock") {
        return Err("Unknown vault action".into());
    }
    let path = root.join("vault.sqlite");
    if action != "initialize" && !path.is_file() {
        return Err("Initialize the local vault first.".into());
    }
    let mut db = crate::sqlite::open(path).map_err(sql)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sql)?;
    tx.execute_batch(crate::workspace::legacy_baseline::other_files::VAULT)
        .map_err(sql)?;
    if action == "initialize" {
        accessible(&tx)?;
        master(&tx, root, provider, true)?;
    } else {
        if action == "unlock" {
            master(&tx, root, provider, false)?;
        }
        tx.execute("INSERT INTO vault_state(id,locked) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET locked=excluded.locked",[action=="lock"]).map_err(sql)?;
    }
    tx.commit().map_err(sql)?;
    status(root)
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct VaultStatus {
    initialized: bool,
    locked: bool,
    count: i64,
}

#[tauri::command]
pub async fn vault_control(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    action: String,
) -> Result<VaultStatus, String> {
    let root = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || control(&root, &Keychain, &action))
        .await
        .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(crate::err)
}
