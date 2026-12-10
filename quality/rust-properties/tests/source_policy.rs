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
        "integrations/chrome-host/src",
        "integrations/worker/src",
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
