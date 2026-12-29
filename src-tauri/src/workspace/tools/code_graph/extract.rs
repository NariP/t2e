use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Default)]
pub(super) struct Facts {
    pub defs: Vec<Definition>,
    pub imports: Vec<String>,
    pub refs: BTreeMap<String, Vec<u32>>,
}
#[derive(Serialize, Deserialize)]
pub(super) struct Definition {
    pub kind: String,
    pub name: String,
    pub line: u32,
    pub signature: String,
    pub exported: bool,
    #[serde(rename = "endLine")]
    pub end: u32,
}

struct Token<'a> {
    text: &'a str,
    line: u32,
    start: usize,
    literal: bool,
}

fn ident(c: u8) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, b'_' | b'$') || c >= 128
}

fn scan<'a>(source: &'a str, lang: &str) -> Vec<Token<'a>> {
    let b = source.as_bytes();
    let mut i = 0;
    let mut line = 1;
    let mut out = vec![];
    while i < b.len() {
        let start = i;
        let rest = &b[i..];
        let c = b[i];
        let mut literal = false;
        if c.is_ascii_whitespace() {
            line += u32::from(c == b'\n');
            i += 1;
            continue;
        }
        if (lang == "py" && c == b'#') || (lang != "py" && rest.starts_with(b"//")) {
            i += rest.iter().position(|x| *x == b'\n').unwrap_or(rest.len());
            continue;
        }
        if lang != "py" && rest.starts_with(b"/*") {
            i += 2;
            let mut level = 1;
            while i < b.len() && level > 0 {
                if lang == "rs" && b[i..].starts_with(b"/*") {
                    level += 1;
                    i += 2
                } else if b[i..].starts_with(b"*/") {
                    level -= 1;
                    i += 2
                } else {
                    line += u32::from(b[i] == b'\n');
                    i += 1
                }
            }
            continue;
        }
        let hashes = if lang == "rs" && c == b'r' {
            rest[1..].iter().take_while(|x| **x == b'#').count()
        } else {
            0
        };
        let raw = lang == "rs" && c == b'r' && rest.get(1 + hashes) == Some(&b'"');
        if lang == "rs" && c == b'\'' {
            let mut chars = source[start + 1..].chars();
            let is_lifetime = match chars.next() {
                Some('\\') | None => false,
                Some(first) => {
                    (first.is_alphabetic() || first == '_') && chars.next() != Some('\'')
                }
            };
            if is_lifetime {
                i += 1;
                continue;
            }
        }
        if raw || matches!(c, b'"' | b'\'' | b'`') {
            literal = true;
            if raw {
                i += 1 + hashes
            }
            let quote = b[i];
            let width = if lang == "py" && b[i..].starts_with(&[quote; 3]) {
                3
            } else {
                1
            };
            let end = i + width;
            i = end;
            while i < b.len() {
                if b[i..].starts_with(&b[end - width..end])
                    && b[i + width..]
                        .iter()
                        .take(hashes)
                        .filter(|x| **x == b'#')
                        .count()
                        == hashes
                {
                    i += width + hashes;
                    break;
                }
                if b[i] == b'\\' && !raw && !(lang == "go" && quote == b'`') && i + 1 < b.len() {
                    i += 1
                }
                i += 1;
            }
        } else {
            i += 1;
            if ident(c) {
                while i < b.len() && ident(b[i]) {
                    i += 1
                }
            }
        }
        let text = &source[start..i];
        out.push(Token {
            text,
            start,
            line,
            literal,
        });
        line += text.bytes().filter(|v| *v == b'\n').count() as u32;
    }
    out
}

fn keyword(s: &str) -> bool {
    matches!(
        s,
        "fn" | "func"
            | "function"
            | "import"
            | "from"
            | "export"
            | "as"
            | "use"
            | "pub"
            | "def"
            | "class"
            | "let"
            | "var"
            | "const"
            | "mod"
            | "struct"
            | "enum"
            | "type"
            | "trait"
            | "interface"
            | "impl"
            | "return"
            | "if"
            | "else"
            | "self"
            | "this"
            | "super"
            | "crate"
            | "async"
            | "await"
            | "mut"
            | "for"
            | "in"
            | "of"
            | "while"
            | "match"
            | "case"
            | "switch"
            | "break"
            | "continue"
            | "true"
            | "false"
            | "None"
            | "True"
            | "False"
            | "null"
            | "void"
            | "new"
            | "default"
            | "static"
            | "package"
            | "pass"
            | "and"
            | "or"
            | "not"
            | "try"
            | "catch"
            | "except"
            | "with"
            | "where"
            | "move"
            | "ref"
            | "unsafe"
            | "dyn"
            | "extends"
            | "implements"
            | "public"
            | "private"
            | "protected"
            | "readonly"
            | "throw"
            | "throws"
            | "finally"
            | "defer"
            | "go"
            | "range"
            | "select"
            | "chan"
            | "map"
            | "is"
            | "yield"
            | "loop"
            | "extern"
            | "abstract"
    )
}

pub(super) fn extract(source: &str, lang: &str) -> Facts {
    let tokens = scan(source, lang);
    let mut facts = Facts::default();
    let mut pairs = vec![tokens.len(); tokens.len()];
    let mut stack = vec![];
    for (i, t) in tokens.iter().enumerate() {
        match t.text {
            "(" | "{" | "[" => stack.push(i),
            ")" | "}" | "]" => {
                if let Some(open) = stack.pop() {
                    pairs[open] = i
                }
            }
            _ => {}
        }
    }
    let at = |i: usize| tokens.get(i).map_or("", |t| t.text);
    let mut declared = vec![false; tokens.len()];
    let mut classes: Vec<(usize, usize, usize)> = Vec::new();
    let mut line_starts = vec![0];
    line_starts.extend(source.match_indices('\n').map(|(i, _)| i + 1));
    let indent = |v: &Token| v.start - line_starts[v.line as usize - 1];
    for (i, t) in tokens.iter().enumerate() {
        let word = t.text;
        let prev = at(i.wrapping_sub(1));
        let next = at(i + 1);
        let line_end = || {
            i + tokens[i..]
                .iter()
                .take_while(|v| v.line == t.line && v.text != ";")
                .count()
        };
        if lang == "rs" && matches!(word, "use" | "mod") {
            let path = tokens[i + 1..line_end()]
                .iter()
                .take_while(|v| !matches!(v.text, "as" | "{"))
                .map(|v| v.text)
                .collect::<String>();
            if !path.is_empty() {
                facts.imports.push(path)
            }
        }
        if lang == "py"
            && (word == "from"
                || word == "import"
                    && !tokens[..i]
                        .iter()
                        .rev()
                        .take_while(|v| v.line == t.line)
                        .any(|v| v.text == "from"))
        {
            for part in tokens[i + 1..line_end()].split(|v| v.text == ",") {
                let name = part
                    .iter()
                    .take_while(|v| !matches!(v.text, "import" | "as"))
                    .map(|v| v.text)
                    .collect::<String>();
                if !name.is_empty() {
                    facts.imports.push(name)
                }
                if word == "from" {
                    break;
                }
            }
        }
        if lang == "go" && word == "import" {
            let end = if next == "(" {
                pairs[i + 1]
            } else {
                line_end()
            };
            for v in &tokens[i + 1..end] {
                if v.literal {
                    facts.imports.push(v.text.trim_matches(['"', '`']).into())
                }
            }
        }
        if matches!(lang, "ts" | "js")
            && t.literal
            && (matches!(prev, "import" | "from")
                || prev == "(" && i >= 2 && matches!(at(i - 2), "require" | "import"))
        {
            facts
                .imports
                .push(word.trim_matches(['"', '\'', '`']).into());
        }
        if t.literal || declared[i] {
            continue;
        }
        let mut n = i + 1;
        let kind = match word {
            "func" if lang == "go" && next == "(" => {
                n = pairs[n] + 1;
                "method"
            }
            "fn" if lang == "rs" => "function",
            "function" if matches!(lang, "ts" | "js") => {
                if next == "*" {
                    n += 1
                }
                "function"
            }
            "def" if lang == "py" => "function",
            "func" if lang == "go" => "function",
            "struct" | "type" | "enum" | "interface"
                if !matches!(prev, "import" | ".") && lang != "py" =>
            {
                "type"
            }
            "trait" if lang == "rs" => "trait",
            "impl" if lang == "rs" => {
                if let Some(open) = (i + 1..tokens.len().min(i + 128)).find(|&j| at(j) == "{") {
                    classes.push((i, pairs[open], 0));
                }
                continue;
            }
            "class" => "class",
            "mod" if lang == "rs" => "module",
            "const" | "var" | "let" if lang != "rs" || word == "const" => {
                if matches!(lang, "ts" | "js")
                    && tokens[i + 1..line_end()]
                        .windows(2)
                        .any(|p| p[0].text == "=" && p[1].text == ">")
                {
                    "function"
                } else {
                    "const"
                }
            }
            _ if matches!(lang, "ts" | "js")
                && next == "("
                && matches!(
                    prev,
                    "{" | "}" | ";" | "static" | "async" | "public" | "private"
                )
                && !keyword(word)
                && at(pairs[i + 1] + 1) == "{" =>
            {
                n = i;
                "method"
            }
            _ if lang == "py"
                && next == "="
                && at(i + 2) != "="
                && word.chars().next().is_some_and(char::is_uppercase) =>
            {
                n = i;
                "const"
            }
            _ => {
                if !keyword(word)
                    && word
                        .as_bytes()
                        .first()
                        .is_some_and(|c| ident(*c) && !c.is_ascii_digit())
                {
                    let refs = facts.refs.entry(word.into()).or_default();
                    if refs.last() != Some(&t.line) {
                        refs.push(t.line)
                    }
                }
                continue;
            }
        };
        let name = at(n);
        if !name.as_bytes().first().is_some_and(|c| ident(*c)) || keyword(name) {
            continue;
        }
        declared[n] = true;
        let mut begin = i;
        while begin > 0
            && matches!(
                at(begin - 1),
                "pub" | "async" | "export" | "default" | "static" | "public" | "private" | "unsafe"
            )
        {
            begin -= 1
        }

        let binding = matches!(word, "const" | "let" | "var");
        let mut stop = n + 1;
        while stop < tokens.len() && stop - n < 256 {
            let v = &tokens[stop];
            if matches!(v.text, "{" | ";")
                || lang == "py" && v.text == ":"
                || v.text == "=" && kind != "function" && word != "type"
                || binding && v.line > t.line && at(stop - 1) == ">"
                || binding && v.text == "=" && at(stop + 1) == ">" && at(stop + 2) != "{"
                || v.line > t.line
                    && matches!(
                        v.text,
                        "export" | "fn" | "def" | "const" | "class" | "function"
                    )
            {
                break;
            }
            if matches!(v.text, "(" | "[") && pairs[stop] < tokens.len() {
                stop = pairs[stop]
            }
            stop += 1;
        }
        let end = if lang == "py" {
            tokens[stop..]
                .iter()
                .take_while(|v| v.line == t.line || indent(v) > indent(&tokens[begin]))
                .last()
                .map_or(t.line, |v| v.line)
        } else if at(stop) == "{" {
            tokens
                .get(pairs[stop])
                .map_or(line_count(&tokens), |v| v.line)
        } else {
            tokens[stop - 1].line
        };
        let method = kind == "function"
            && classes.iter().any(|&(start, last, col)| {
                start < i && i <= last && (lang != "py" || indent(t) > col)
            });
        if matches!(kind, "class" | "trait") {
            let last = if lang == "py" {
                tokens.partition_point(|v| v.line <= end).saturating_sub(1)
            } else if at(stop) == "{" {
                pairs[stop]
            } else {
                i
            };
            classes.push((i, last, indent(t)))
        }
        let signature = tokens[begin..stop]
            .iter()
            .filter(|v| !v.literal)
            .map(|v| v.text)
            .collect::<Vec<_>>()
            .join(" ");
        facts.defs.push(Definition {
            kind: if method { "method" } else { kind }.into(),
            name: name.into(),
            line: t.line,
            end,
            signature: signature.chars().take(160).collect(),
            exported: match lang {
                "py" => !name.starts_with('_'),
                "go" => name.starts_with(char::is_uppercase),
                _ => matches!(at(begin), "pub" | "export" | "public"),
            },
        });
    }
    facts
}

fn line_count(tokens: &[Token]) -> u32 {
    tokens.last().map_or(1, |v| v.line)
}
