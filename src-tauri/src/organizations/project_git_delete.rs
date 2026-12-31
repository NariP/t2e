use super::super::{flock, File, FlockOperation};
use super::*;
use crate::language::Language;

#[derive(Default)]
pub(crate) struct Cleanup {
    pub warnings: Vec<String>,
    pub revisions: Vec<String>,
    folders: Vec<Folder>,
}

struct Folder {
    _lock: File,
    tree: PathBuf,
    source: PathBuf,
    branches: Vec<(PathBuf, String, String)>,
    confirmed: bool,
}

fn contents(path: &Path) -> Result<Vec<PathBuf>> {
    if !path.try_exists().map_err(err)? {
        return Ok(vec![]);
    }
    let mut paths = fs::read_dir(path)
        .map_err(err)?
        .map(|entry| entry.map(|e| e.path()))
        .collect::<std::io::Result<Vec<_>>>()
        .map_err(err)?;
    paths.sort();
    Ok(paths)
}

impl Cleanup {
    fn files(&mut self, language: Language, folder: &Path, files: Vec<PathBuf>) {
        if files.is_empty() {
            return;
        }
        let label = folder.display();
        let names = files
            .iter()
            .take(5)
            .map(|file| file.display().to_string())
            .collect::<Vec<_>>()
            .join(", ");
        let count = files.len();
        self.warnings.push(language.fill(
            "{label} — {count} kept or local files and folders will be deleted, including {names}.",
            "{label}에 보관했거나 따로 만든 파일·폴더 {count}개를 지워요. 예: {names}",
            &[("label", &label), ("count", &count), ("names", &names)],
        ));
        self.revisions.extend(
            files
                .into_iter()
                .map(|file| folder.join(file).display().to_string()),
        );
    }

    fn branch(
        &mut self,
        language: Language,
        repo: &Path,
        reference: &str,
        label: &str,
    ) -> Result<String> {
        let tip = line(repo, &["rev-parse", "--verify", reference])?;
        self.revisions
            .push(format!("{} {reference} {tip}", repo.display()));
        let count = line(
            repo,
            &[
                "rev-list",
                "--count",
                reference,
                "--not",
                &format!(
                    "--exclude={}",
                    reference.strip_prefix("refs/heads/").unwrap_or(reference)
                ),
                "--branches",
                "--tags",
                "--remotes",
            ],
        )?;
        if count != "0" {
            self.warnings.push(language.fill(
                "{label} — commits only on this conversation’s branch: {count}.",
                "{label} — 이 대화의 브랜치에만 있는 커밋 {count}개를 지워요.",
                &[("label", &label), ("count", &count)],
            ));
        }
        Ok(tip)
    }

    fn inspect(&mut self, db: &Connection, id: &str, ids: &[String]) -> Result<()> {
        if db.query_row("SELECT EXISTS(SELECT 1 FROM project_features WHERE id=?1 AND (state IN ('active','parked') OR (SELECT count(*) FROM threads WHERE feature_id=?1)>1))",[id],|r|r.get::<_,bool>(0)).map_err(err)?{return Ok(())}
        let Some(state) = registered(db, id)? else {
            return Ok(());
        };
        usable_thread(id)?;
        let sharers = sharing(db, id)?;
        if sharers[0] != id {
            return Ok(());
        }
        let language = Language::for_database(db);
        for other in &sharers {
            if ids.contains(other) {
                continue;
            }
            if model::thread_space(db, other)
                .optional()
                .map_err(err)?
                .is_some()
            {
                return Err(language
                    .text(
                        "Another chat still shares this work folder.",
                        "다른 대화가 이 작업 폴더를 함께 쓰고 있어요.",
                    )
                    .into());
            }
        }
        let root = Path::new(db.path().ok_or("Missing database.")?)
            .parent()
            .ok_or("Missing profile.")?;
        let parent = data_root(root)?;
        let tree = parent.join(id);
        let lock = super::super::open_tree_lock(&parent, id)?;
        flock(&lock, FlockOperation::NonBlockingLockExclusive).map_err(|_| {
            language.text(
                "The work folder is busy. Try again.",
                "작업 폴더를 사용 중이에요. 다시 시도해 주세요.",
            )
        })?;
        if in_use(db, &sharers, &tree)? || serving_from(root, &tree) {
            return Err(language
                .text("The work folder is in use.", "작업 폴더를 사용 중이에요.")
                .into());
        }
        let shelf = shelf(&tree)?;
        for path in [&tree, &shelf] {
            if path.symlink_metadata().is_ok() && path.canonicalize().map_err(err)? != *path {
                return Err(language
                    .text(
                        "The work folder path is invalid.",
                        "작업 폴더 경로가 올바르지 않아요.",
                    )
                    .into());
            }
        }
        let present = tree.try_exists().map_err(err)?;
        let saved = kept(db, id)?;
        self.revisions.push(format!("{id} {present}"));
        if !present
            && saved
                .as_ref()
                .is_none_or(|b| b.values().all(Option::is_none))
            && !shelf.exists()
            && state == "source"
        {
            return Ok(());
        }
        let source = connected_source(db, id)?.ok_or_else(|| {
            language.text(
                "Reconnect the project before deleting this chat.",
                "대화를 지우려면 프로젝트 폴더를 다시 연결해 주세요.",
            )
        })?;
        if source.starts_with(&tree) || source.starts_with(&shelf) {
            return Err(language
                .text(
                    "The work folder path is invalid.",
                    "작업 폴더 경로가 올바르지 않아요.",
                )
                .into());
        }
        let prior_warnings = self.warnings.len();
        self.files(
            language,
            &shelf,
            contents(&shelf)?
                .into_iter()
                .filter_map(|p| p.file_name().map(PathBuf::from))
                .collect(),
        );
        let mut branches = saved.unwrap_or_default();
        if present {
            mapped(&tree, &source)?;
            let open = open_branches(&tree)?;
            if !is_repository(&tree) {
                let extras = contents(&tree)?
                    .into_iter()
                    .filter_map(|p| p.file_name().map(OsStr::to_owned))
                    .filter(|name| {
                        name != OsStr::new(super::super::FINDER_NOTES)
                            && !open.contains_key(name.to_string_lossy().as_ref())
                    })
                    .map(PathBuf::from)
                    .collect();
                self.files(language, &tree, extras);
            }
            for (name, current) in open {
                let dir = within(&tree, &name);
                if !dir.join(".git").symlink_metadata().map_err(err)?.is_file()
                    || super::super::common(&dir)?.starts_with(&tree)
                {
                    return Err(language
                        .text(
                            "Check the linked worktree before deleting this chat.",
                            "대화를 지우기 전에 연결된 작업 폴더를 확인해 주세요.",
                        )
                        .into());
                }
                let status = super::super::pending_changes(&dir)?;
                if !status.is_empty() {
                    let count = status
                        .split(|b| *b == b'\n')
                        .filter(|s| !s.is_empty())
                        .count();
                    let path = dir.display();
                    self.warnings.push(language.fill(
                        "{path} — {count} uncommitted changes or new files will be deleted.",
                        "{path}의 커밋하지 않은 변경·새 파일 {count}개를 지워요.",
                        &[("path", &path), ("count", &count)],
                    ));
                    self.revisions
                        .push(String::from_utf8_lossy(&status).into_owned());
                }
                self.files(language, &dir, ignored_paths(&dir)?);
                if current.is_none() {
                    self.branch(language, &dir, "HEAD", &dir.display().to_string())?;
                }
                branches.insert(name, current);
            }
        }
        if branches.is_empty() && !present && state != "source" {
            branches = recorded_branches(db, id, &source)?
        }
        let mut folder = Folder {
            _lock: lock,
            tree,
            source,
            branches: vec![],
            confirmed: self.warnings.len() != prior_warnings,
        };
        for (name, branch) in branches {
            let repo = within(&folder.source, &name);
            let Some(branch) = branch.filter(|b| {
                super::super::features::metadata(db, id).is_ok_and(|v| {
                    v.as_object().is_some_and(|m| {
                        m.values()
                            .any(|e| e["branch"] == *b && e["app_owned"] == true)
                    })
                })
            }) else {
                continue;
            };
            if !repo.starts_with(&folder.source)
                || repo.canonicalize().map_err(err)? != repo
                || !is_repository(&repo)
            {
                return Err(language
                    .text(
                        "The original repository is missing.",
                        "원본 저장소를 찾지 못했어요.",
                    )
                    .into());
            }
            if !branch_exists(&repo, &branch) {
                continue;
            }
            if let Some(path) = open_elsewhere(&repo, &branch) {
                if Path::new(&path) != within(&folder.tree, &name) {
                    return Err(language
                        .text(
                            "The branch is open in another worktree.",
                            "다른 작업 폴더에서 이 브랜치를 사용 중이에요.",
                        )
                        .into());
                }
            }
            let label = format!("{} ({branch})", repo.display());
            let tip = self.branch(language, &repo, &format!("refs/heads/{branch}"), &label)?;
            folder.branches.push((repo, branch, tip));
        }
        self.folders.push(folder);
        Ok(())
    }

    pub(crate) fn execute(&self) -> Result<()> {
        for folder in &self.folders {
            if folder.tree.try_exists().map_err(err)? {
                super::super::remove_checkout(&folder.source, &folder.tree, folder.confirmed)?;
            }
            let shelf = shelf(&folder.tree)?;
            if shelf.try_exists().map_err(err)? {
                fs::remove_dir_all(shelf).map_err(err)?
            }
            for (repo, branch, tip) in &folder.branches {
                command(
                    repo,
                    &[
                        "update-ref",
                        "--no-deref",
                        "-d",
                        &format!("refs/heads/{branch}"),
                        tip,
                    ],
                    16384,
                )?;
            }
        }
        Ok(())
    }
}

pub(crate) fn cleanup(db: &Connection, ids: &[String]) -> Result<Cleanup> {
    let mut review = Cleanup::default();
    for id in ids {
        review.inspect(db, id, ids)?
    }
    Ok(review)
}
