use super::vault::{self, WrappingKey};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
use uuid::Uuid;
use zeroize::Zeroizing;

const LIMIT: u64 = 2 * 1024 * 1024;
fn load(path: &Path) -> Result<Zeroizing<String>, String> {
    let file = File::open(path).map_err(|_| "Unable to open the selected credential file.")?;
    let meta = file
        .metadata()
        .map_err(|_| "Unable to inspect the credential file.")?;
    if !meta.is_file() || meta.len() > LIMIT {
        return Err("Choose a regular credential file under 2 MiB.".into());
    }
    let mut source = Zeroizing::new(String::new());
    file.take(LIMIT + 1)
        .read_to_string(&mut source)
        .map_err(|_| "Choose a UTF-8 credential file.")?;
    if source.len() as u64 > LIMIT {
        return Err("Credential file is too large.".into());
    }
    Ok(source)
}
fn values(text: &str) -> Result<BTreeMap<String, Zeroizing<String>>, String> {
    let mut rows = BTreeMap::new();
    let mut lines = text.trim_start_matches('\u{feff}').lines().enumerate();
    while let Some((index, line)) = lines.next() {
        let line = line.trim();
        if line.starts_with('#') || line.is_empty() {
            continue;
        }
        let invalid = || format!("Invalid environment assignment at line {}.", index + 1);
        let line = line.strip_prefix("export ").unwrap_or(line);
        let (name, raw) = line.split_once('=').ok_or_else(invalid)?;
        let name = name.trim();
        if name.is_empty()
            || name.as_bytes()[0].is_ascii_digit()
            || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        {
            return Err(invalid());
        }
        let raw = raw.trim_start();
        let value = match raw.chars().next() {
            Some(q @ ('\'' | '"')) => {
                let mut row = &raw[1..];
                let mut val = Zeroizing::new(String::new());
                'quoted: loop {
                    let mut iter = row.char_indices();
                    while let Some((i, c)) = iter.next() {
                        if c == q {
                            let tail = row[i + c.len_utf8()..].trim();
                            if !tail.is_empty() && !tail.starts_with('#') {
                                return Err(invalid());
                            }
                            break 'quoted;
                        }
                        if q == '"' && c == '\\' {
                            match iter.next().map(|(_, c)| c) {
                                Some('n') => val.push('\n'),
                                Some('r') => val.push('\r'),
                                Some('t') => val.push('\t'),
                                Some(c @ ('"' | '\\')) => val.push(c),
                                Some(other) => {
                                    val.push('\\');
                                    val.push(other);
                                }
                                None => val.push('\\'),
                            }
                        } else {
                            val.push(c);
                        }
                    }
                    let (_, next) = lines.next().ok_or_else(invalid)?;
                    val.push('\n');
                    row = next;
                }
                val
            }
            _ => Zeroizing::new(
                raw.split_once(" #")
                    .map(|(v, _)| v)
                    .unwrap_or(raw)
                    .trim_end()
                    .to_owned(),
            ),
        };
        if value.is_empty() {
            rows.remove(name);
        } else {
            rows.insert(name.to_owned(), value);
        }
    }
    Ok(rows)
}

#[derive(Clone, Copy)]
enum Format {
    Env,
    PasswordCsv,
}
struct Row {
    name: String,
    service: Option<String>,
    secret: Zeroizing<String>,
}
fn rows(text: &str, format: Format) -> Result<Vec<Row>, String> {
    if matches!(format, Format::Env) {
        return Ok(values(text)?
            .into_iter()
            .map(|(name, secret)| Row {
                name,
                service: None,
                secret,
            })
            .collect());
    }
    let mut csv = csv::Reader::from_reader(text.trim_start_matches('\u{feff}').as_bytes());
    let headers = csv
        .headers()
        .map_err(|_| "Cannot read password CSV headers.")?
        .clone();
    let find = |names: &[&str]| {
        headers.iter().position(|header| {
            names
                .iter()
                .any(|name| header.trim().eq_ignore_ascii_case(name))
        })
    };
    let pw = find(&["password"]).ok_or("The CSV must include a password column.")?;
    let user = find(&["username", "login_username", "login"]);
    let url = find(&["url", "website", "login_uri", "origin"]);
    let name = find(&["name", "title"]);
    if url.is_none() && name.is_none() {
        return Err("The CSV must include a website or name column.".into());
    }
    let mut rows = Vec::new();
    for row in csv.records() {
        let record = row.map_err(|_| "Invalid password CSV record.")?;
        let field = |i: Option<usize>| i.and_then(|n| record.get(n)).unwrap_or("").trim();
        let secret = record.get(pw).unwrap_or("");
        if secret.is_empty() {
            continue;
        }
        let host = url::Url::parse(field(url))
            .ok()
            .and_then(|u| u.host_str().map(str::to_owned));
        let service = host.unwrap_or_else(|| {
            field(name)
                .chars()
                .filter(|c| !c.is_control())
                .take(120)
                .collect()
        });
        if service.is_empty() {
            return Err("An imported account is missing a service name.".into());
        }
        let account = field(user)
            .chars()
            .filter(|c| !c.is_control())
            .take(80)
            .collect::<String>();
        let label = if account.is_empty() {
            service.clone()
        } else {
            format!("{service} · {account}")
        };
        rows.push(Row {
            name: label.chars().take(120).collect(),
            service: Some(service),
            secret: Zeroizing::new(secret.to_owned()),
        });
        if rows.len() > 5000 {
            return Err("Choose a password export with at most 5,000 accounts.".into());
        }
    }
    Ok(rows)
}
#[derive(Serialize, Clone)]
pub struct Entry {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service: Option<String>,
}
#[derive(Serialize, Clone)]
pub struct Summary {
    pub ticket: String,
    pub entries: Vec<Entry>,
}

pub struct Preview {
    format: Format,
    path: PathBuf,
    digest: [u8; 32],
    summary: Summary,
}
impl Preview {
    pub fn open(path: &Path) -> Result<Self, String> {
        Self::from_path(path, Format::Env)
    }
    pub fn open_csv(path: &Path) -> Result<Self, String> {
        Self::from_path(path, Format::PasswordCsv)
    }
    fn from_path(path: &Path, format: Format) -> Result<Self, String> {
        let text = load(path)?;
        let digest = Sha256::digest(text.as_bytes()).into();
        let entries = rows(&text, format)?
            .into_iter()
            .map(|row| Entry {
                id: Uuid::new_v4().to_string(),
                name: row.name,
                service: row.service,
            })
            .collect();
        Ok(Self {
            format,
            path: path.to_owned(),
            digest,
            summary: Summary {
                ticket: Uuid::new_v4().to_string(),
                entries,
            },
        })
    }
    pub fn summary(&self) -> Summary {
        self.summary.clone()
    }
    pub fn apply(
        &self,
        root: &Path,
        provider: &impl WrappingKey,
        ids: &[String],
    ) -> Result<(), String> {
        let selected: HashSet<&String> = ids.iter().collect();
        if ids.is_empty()
            || selected.len() != ids.len()
            || !ids
                .iter()
                .all(|id| self.summary.entries.iter().any(|e| &e.id == id))
        {
            return Err("Choose entries from the current preview.".into());
        }
        let text = load(&self.path)?;
        if <[u8; 32]>::from(Sha256::digest(text.as_bytes())) != self.digest {
            return Err("The selected file changed. Open a fresh preview.".into());
        }
        let values = rows(&text, self.format)?;
        let rows: Vec<_> = self
            .summary
            .entries
            .iter()
            .zip(values.iter())
            .filter(|(entry, _)| selected.contains(&entry.id))
            .map(|(entry, row)| (entry.id.as_str(), row.secret.as_bytes()))
            .collect();
        vault::write_secrets(root, provider, &rows)
    }
}

fn selected() -> &'static Mutex<Option<Preview>> {
    static PREVIEW: OnceLock<Mutex<Option<Preview>>> = OnceLock::new();
    PREVIEW.get_or_init(Mutex::default)
}
#[tauri::command]
pub async fn choose_env_credentials() -> Result<Option<Summary>, String> {
    choose(Format::Env).await
}
#[tauri::command]
pub async fn choose_password_csv() -> Result<Option<Summary>, String> {
    choose(Format::PasswordCsv).await
}
async fn choose(format: Format) -> Result<Option<Summary>, String> {
    let picker = rfd::AsyncFileDialog::new();
    let choice = match format {
        Format::Env => picker.set_title("Select an environment file to preview key names"),
        Format::PasswordCsv => picker
            .set_title("Choose your exported password CSV")
            .add_filter("CSV", &["csv"]),
    }
    .pick_file()
    .await;
    tauri::async_runtime::spawn_blocking(move || {
        let preview = choice
            .map(|f| Preview::from_path(f.path(), format))
            .transpose()?;
        let summary = preview.as_ref().map(Preview::summary);
        *selected().lock().map_err(|_| "Unable to retain preview.")? = preview;
        Ok(summary)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn import_env_credentials(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    ticket: String,
    ids: Vec<String>,
) -> Result<(), String> {
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = selected().lock().map_err(|_| "Preview unavailable.")?;
        let preview = guard
            .as_ref()
            .filter(|p| p.summary.ticket == ticket)
            .ok_or("Open the file preview again.")?;
        preview.apply(&root, &vault::Keychain, &ids)
    })
    .await
    .map_err(|e| e.to_string())?
}
