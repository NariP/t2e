use serde_json::Value;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use tauri::State;

pub struct ProfileRoot(pub PathBuf);

impl ProfileRoot {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        if !path.is_absolute() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "The profile path must be absolute",
            ));
        }
        fs::create_dir_all(&path)?;
        let root = fs::canonicalize(path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700))?;
        }
        Ok(Self(root))
    }

    pub fn start(path: PathBuf) -> io::Result<Self> {
        let root = Self::open(path)?;
        crate::organizations::git_routing::clear_stale(&root.0)?;
        let _resumable =
            crate::workspace::model::recover_after_restart(&root.0).map_err(io::Error::other)?;
        Ok(root)
    }

    fn section(&self, name: &str) -> io::Result<PathBuf> {
        if name.is_empty()
            || name.len() > 80
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid profile section",
            ));
        }
        Ok(self.0.join("settings").join(format!("{name}.json")))
    }

    pub fn read(&self, section: &str) -> io::Result<Option<Value>> {
        match fs::File::open(self.section(section)?) {
            Ok(file) => Ok(Some(serde_json::from_reader(file)?)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub fn write(&self, section: &str, value: &Value) -> io::Result<()> {
        let path = self.section(section)?;
        let dir = self.0.join("settings");
        fs::create_dir_all(&dir)?;
        let mut pending = tempfile::NamedTempFile::new_in(&dir)?;
        serde_json::to_writer(&mut pending, value)?;
        pending.flush()?;
        pending.as_file().sync_all()?;
        pending.persist(path)?;
        fs::File::open(dir)?.sync_all()?;
        if section == "preferences" {
            crate::organizations::run_records::policy_change(&self.0, value)
                .map_err(io::Error::other)?;
        }
        Ok(())
    }

    pub fn webview_id(&self) -> [u8; 16] {
        use sha2::{Digest, Sha256};
        let bytes = Sha256::digest(Path::new(&self.0).as_os_str().as_encoded_bytes());
        let mut id = [0; 16];
        id.copy_from_slice(&bytes[..16]);
        id
    }
}

#[tauri::command(async)]
pub fn read_profile_section(
    root: State<'_, ProfileRoot>,
    section: String,
) -> Result<Option<Value>, String> {
    root.read(&section).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn write_profile_section(
    root: State<'_, ProfileRoot>,
    section: String,
    value: Value,
) -> Result<(), String> {
    root.write(&section, &value).map_err(|e| e.to_string())
}
