use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};

fn git(repo: &Path, args: &[&OsStr]) -> Result<Vec<u8>, String> {
    let _slot = crate::git_pool::acquire();
    let result = Command::new("/usr/bin/git")
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .current_dir(repo)
        .args(args)
        .output()
        .map_err(|_| "Git could not start.")?;
    if !result.status.success() {
        return Err("Git could not open or update this repository.".into());
    }
    Ok(result.stdout)
}

struct ConfigLock(Option<PathBuf>);
impl Drop for ConfigLock {
    fn drop(&mut self) {
        if let Some(path) = &self.0 {
            let _ = fs::remove_file(path);
        }
    }
}

pub fn write_identity(repo: &Path, name: &str, email: &str) -> Result<(), String> {
    if name.trim().is_empty()
        || !email.contains('@')
        || email.chars().any(char::is_whitespace)
        || [name, email]
            .iter()
            .any(|s| s.chars().any(|c| c.is_control() || c == '<' || c == '>'))
    {
        return Err("Invalid Git author name or email.".into());
    }
    let bytes = git(
        repo,
        &[
            "rev-parse".as_ref(),
            "--path-format=absolute".as_ref(),
            "--git-path".as_ref(),
            "config".as_ref(),
        ],
    )?;
    let config = PathBuf::from(
        std::str::from_utf8(&bytes)
            .map_err(|_| "Unsupported repository path.")?
            .trim_end_matches('\n'),
    );
    let dir = config.parent().ok_or("Invalid Git configuration path.")?;
    if !config.is_absolute()
        || !fs::symlink_metadata(&config)
            .map_err(|e| e.to_string())?
            .is_file()
    {
        return Err("Choose a repository with a local Git configuration file.".into());
    }
    let lock = config.with_file_name("config.lock");
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&lock)
        .map_err(|_| "The repository configuration is in use.")?;
    let mut guard = ConfigLock(Some(lock.clone()));
    let draft = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    fs::copy(&config, draft.path()).map_err(|e| e.to_string())?;
    let names = git(
        repo,
        &[
            "config".as_ref(),
            "--local".as_ref(),
            "--name-only".as_ref(),
            "--list".as_ref(),
        ],
    )?;
    for (key, value) in [("user.name", name), ("user.email", email)] {
        if String::from_utf8_lossy(&names)
            .lines()
            .any(|k| k.eq_ignore_ascii_case(key))
        {
            continue;
        }
        git(
            repo,
            &[
                "config".as_ref(),
                "--file".as_ref(),
                draft.path().as_os_str(),
                "--add".as_ref(),
                key.as_ref(),
                value.as_ref(),
            ],
        )?;
    }
    let mut prepared = File::open(draft.path()).map_err(|e| e.to_string())?;
    std::io::copy(&mut prepared, &mut file).map_err(|e| e.to_string())?;
    file.set_permissions(
        fs::metadata(&config)
            .map_err(|e| e.to_string())?
            .permissions(),
    )
    .map_err(|e| e.to_string())?;
    file.flush()
        .and_then(|()| file.sync_all())
        .map_err(|e| e.to_string())?;
    fs::rename(&lock, &config).map_err(|e| e.to_string())?;
    guard.0.take();
    File::open(dir)
        .and_then(|d| d.sync_all())
        .map_err(|e| e.to_string())
}
