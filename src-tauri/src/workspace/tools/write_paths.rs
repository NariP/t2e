use super::{error, Result};
use rusqlite::Connection;
use std::path::{Component, Path};

fn outside(folder: &Path, text: &str) -> bool {
    let path = Path::new(text);
    if text.starts_with("~/")
        || text.starts_with("$HOME/")
        || path.components().any(|c| c == Component::ParentDir)
    {
        return true;
    }
    let candidate = if path.is_absolute() {
        path.to_owned()
    } else {
        folder.join(path)
    };
    if !candidate.starts_with(folder) {
        return true;
    }
    for part in candidate.ancestors() {
        if part.exists() || part.is_symlink() {
            return !part.canonicalize().is_ok_and(|p| p.starts_with(folder));
        }
    }
    false
}

fn writing(before: &str, after: &str) -> bool {
    let after = after.trim_start();
    let mut args = before.split_whitespace();
    if matches!(args.next(), Some("cp" | "mv" | "install")) {
        return args.any(|arg| !arg.starts_with('-'));
    }
    let outputs = [
        "write",
        "save",
        "output",
        "export",
        "create",
        "render",
        "generate",
        "edit",
        "modify",
        "mkdir",
        "touch",
        "copy to",
        "move to",
        " >",
        "-o ",
        "저장",
        "출력",
        "제작",
        "결과",
        "생성",
        "만들",
        "작성",
        "수정",
        "내보",
        "옮겨",
        "작업 폴더",
        "작업 경로",
    ];
    let inputs = [
        "read",
        "input",
        "reference",
        "from ",
        "inspect",
        "참고",
        "참조",
        "읽",
        "입력",
        "원본",
        "확인",
        "분석",
        "비교",
        "analy",
        "compare",
    ];
    let last = |words: &[&str]| words.iter().filter_map(|w| before.rfind(w)).max();
    let next = |words: &[&str]| words.iter().filter_map(|w| after.find(w)).min();
    if let Some(i) = next(&inputs) {
        if next(&outputs).is_none_or(|o| i < o) && (after.trim_start().starts_with("as ") || i <= 6)
        {
            return false;
        }
    }
    if let Some(o) = next(&outputs) {
        if next(&inputs).is_none_or(|i| o < i)
            && (after.starts_with('에')
                || after.starts_with("로")
                || after.starts_with("으로")
                || after.starts_with('을')
                || after.starts_with('를'))
        {
            return true;
        }
    }
    last(&outputs) > last(&inputs) || before.trim_end().ends_with(" to") && before.contains("copy ")
}

fn invalid(folder: &Path, line: &str) -> Option<String> {
    let line = line.replace("file://", "");
    let mut end = 0;
    for (i, c) in line.char_indices() {
        if i < end || !matches!(c, '/' | '~' | '.' | '$' | 'a') {
            continue;
        }
        let before = &line[..i];
        let rest = &line[i..];
        let prev = before.chars().next_back().unwrap_or(' ');
        if !(prev.is_whitespace() || "=\"'`(:>[".contains(prev)) {
            continue;
        }
        if !["/", "~/", "../", "./", "$HOME/", "agent-home/"]
            .iter()
            .any(|p| rest.starts_with(p))
        {
            continue;
        }
        let quoted = "\"'`".contains(prev);
        let start = rest
            .find("/agent-home/")
            .filter(|n| !quoted && !rest[..*n].contains(" /"))
            .unwrap_or_default();
        let length = rest[start..]
            .find(|ch: char| {
                if quoted {
                    ch == prev
                } else {
                    ch.is_whitespace() || ",;)]".contains(ch)
                }
            })
            .map(|n| start + n)
            .unwrap_or(rest.len());
        let mut path = &rest[..length];
        if !quoted {
            path = path.trim_end_matches(['.', ':']);
            for suffix in ["에서", "으로", "에", "로", "을", "를", "은", "는"] {
                if let Some(base) = path.strip_suffix(suffix) {
                    path = base;
                    break;
                }
            }
        }
        end = i + length;
        let after = &rest[path.len() + usize::from(quoted && length < rest.len())..];
        if !path.is_empty()
            && writing(&before.to_lowercase(), &after.to_lowercase())
            && (path.starts_with("agent-home/")
                || outside(
                    folder,
                    &percent_encoding::percent_decode_str(path).decode_utf8_lossy(),
                ))
        {
            return Some(path.to_owned());
        }
    }
    None
}

fn find(folder: &Path, prompt: &str) -> Option<String> {
    prompt
        .split(['\n', ';'])
        .find_map(|line| invalid(folder, line))
}

#[cfg(test)]
pub(super) fn blocked(folder: &Path, prompt: &str) -> bool {
    find(folder, prompt).is_some()
}

pub(super) fn check(db: &Connection, project: &str, prompt: &str) -> Result<()> {
    let path: Option<String> = db
        .query_row(
            "SELECT path FROM spaces WHERE id=? AND kind='project' AND connected=1",
            [project],
            |r| r.get(0),
        )
        .map_err(error)?;
    if let Some(folder) = path.as_deref().map(Path::new) {
        if let Some(found) = find(folder, prompt) {
            return Err(format!("{found} looks like a write destination outside the assigned project. Replace it with a project-relative path. If it is only an input, write it on its own line as `Read-only reference: {found}`."));
        }
    }
    Ok(())
}
