use std::fs;
use std::path::Path;

fn code_comments(source: &str) -> Vec<usize> {
    let mut offset = 0;
    let mut lines = Vec::new();
    for token in rustc_lexer::tokenize(source) {
        let end = offset + token.len;
        if matches!(
            token.kind,
            rustc_lexer::TokenKind::LineComment | rustc_lexer::TokenKind::BlockComment { .. }
        ) {
            let raw = &source[offset + 2..end];
            let notice = raw.trim_end_matches("*/").trim();
            if !(notice.starts_with("SPDX-License-Identifier: ")
                || notice.starts_with("SPDX-FileCopyrightText: "))
            {
                lines.push(source[..offset].bytes().filter(|c| *c == b'\n').count() + 1);
            }
        }
        offset = end;
    }
    lines
}
fn inspect(dir: &Path, errors: &mut Vec<String>) {
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            inspect(&entry.path(), errors)
        } else if entry.path().extension().is_some_and(|ext| ext == "rs") {
            for line in code_comments(&fs::read_to_string(entry.path()).unwrap()) {
                errors.push(format!(
                    "{}:{line} unreviewed Rust comment",
                    entry.path().display()
                ));
            }
        }
    }
}
#[test]
fn rust_sources_keep_only_required_attribution_comments() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut errors = Vec::new();
    for path in [
        "src-tauri/src",
        "src-tauri/examples",
        "src-tauri/tests",
        "integrations/chrome-host/src",
        "integrations/chrome-host/tests",
        "integrations/worker/src",
        "integrations/worker/tests",
        "quality/rust-properties/tests",
    ] {
        inspect(&root.join(path), &mut errors);
    }
    errors.sort();
    assert!(errors.is_empty(), "{}", errors.join("\n"));
}
#[test]
fn rejects_comments_but_accepts_attribution_and_literals() {
    let source="// SPDX-License-Identifier: Apache-2.0\nlet url = r#\"https://example.invalid/*\"#;\nlet spacing=1;/* inline comment */\n/// pending documentation\n";
    assert_eq!(code_comments(source), vec![3, 4]);
}
fn implicit_transactions(source: &str) -> Vec<usize> {
    source
        .lines()
        .enumerate()
        .filter(|(_, line)| {
            line.contains(".transaction()") || line.contains("unchecked_transaction()")
        })
        .map(|(i, _)| i + 1)
        .collect()
}
fn inspect_transactions(dir: &Path, errors: &mut Vec<String>) {
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if entry.file_type().unwrap().is_dir() {
            inspect_transactions(&path, errors)
        } else if name.ends_with(".rs") && name != "tests.rs" && !name.ends_with("_tests.rs") {
            for line in implicit_transactions(&fs::read_to_string(&path).unwrap()) {
                errors.push(format!(
                    "{}:{line} transaction without Immediate or Deferred",
                    path.display()
                ));
            }
        }
    }
}
#[test]
fn profile_transactions_say_whether_they_take_the_write_lock() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut errors = Vec::new();
    inspect_transactions(&root.join("src-tauri/src"), &mut errors);
    errors.sort();
    assert!(errors.is_empty(), "{}", errors.join("\n"));
}
#[test]
fn implicit_transactions_are_found() {
    let source = "let a = db.transaction()?;\nlet b = db.transaction_with_behavior(Immediate)?;\nlet c = db.unchecked_transaction()?;\n";
    assert_eq!(implicit_transactions(source), vec![1, 3]);
}
