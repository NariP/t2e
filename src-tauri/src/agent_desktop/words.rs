const NAMING: &[&str] = &[
    "application",
    "applications",
    "app",
    "process",
    "processes",
    "window",
    "windows",
    "button",
    "buttons",
    "menu",
    "item",
    "bar",
    "group",
    "tab",
    "row",
    "field",
    "area",
    "checkbox",
    "element",
    "id",
    "named",
    "byname",
    "byid",
    "service",
    "buddy",
    "participant",
];
const TYPING: &[&str] = &["keystroke", "keycode", "click", "clipboard", "pbcopy"];
const POSTING: &[&str] = &[
    "-d",
    "-f",
    "-t",
    "-x",
    "--data",
    "--form",
    "--json",
    "--request",
    "--upload-file",
];

const FIRST: u32 = 0xAC00;
const LEADS: u32 = 0x1100;
const VOWELS: u32 = 0x1161;
const TAILS: u32 = 0x11A7;

fn joined(before: char, next: char) -> Option<char> {
    let (before, next) = (u32::from(before), u32::from(next));
    if (LEADS..LEADS + 19).contains(&before) && (VOWELS..VOWELS + 21).contains(&next) {
        return char::from_u32(FIRST + ((before - LEADS) * 21 + (next - VOWELS)) * 28);
    }
    let is_open = (FIRST..FIRST + 11172).contains(&before) && (before - FIRST).is_multiple_of(28);
    let is_tail = (TAILS + 1..TAILS + 28).contains(&next);
    (is_open && is_tail)
        .then(|| char::from_u32(before + next - TAILS))
        .flatten()
}

pub(crate) fn composed(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for next in text.chars() {
        match out
            .chars()
            .next_back()
            .and_then(|before| joined(before, next))
        {
            Some(whole) => {
                out.pop();
                out.push(whole);
            }
            None => out.push(next),
        }
    }
    out
}

pub(crate) fn spaceless(text: &str) -> String {
    composed(text)
        .split_whitespace()
        .collect::<String>()
        .to_lowercase()
}

pub(crate) fn letters(text: &str) -> String {
    composed(text)
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Reach {
    Types,
    Sends,
}

pub(super) fn reach(script: &str) -> Option<Reach> {
    let script = script.to_lowercase();
    let words: Vec<&str> = script
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect();
    let has = |wanted: &str| words.contains(&wanted);
    let is_posting = has("curl")
        && script.split_whitespace().any(|word| {
            POSTING
                .iter()
                .any(|flag| word == *flag || word.starts_with(&format!("{flag}=")))
        });
    if has("send") || has("sendmail") || script.contains("mail -s") || is_posting {
        return Some(Reach::Sends);
    }
    let has_pair = |first: &str, second: &str| words.windows(2).any(|two| two == [first, second]);
    let is_typing =
        TYPING.iter().any(|word| has(word)) || has_pair("key", "code") || has_pair("set", "value");
    is_typing.then_some(Reach::Types)
}

fn is_named(before: &str) -> bool {
    let before = before.trim_end_matches(|c: char| c.is_whitespace() || "(\\[".contains(c));
    let word = before
        .rsplit(|c: char| !c.is_alphanumeric())
        .next()
        .unwrap_or_default()
        .to_lowercase();
    NAMING.contains(&word.as_str())
}

pub(super) fn written(script: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut rest = 0;
    while let Some(at) = script[rest..].find(['"', '\'']).map(|at| rest + at) {
        let quote = script[at..].chars().next().unwrap_or('"');
        let start = at + 1;
        let mut is_escaped = false;
        let end = script[start..]
            .char_indices()
            .find(|(_, c)| {
                let is_end = *c == quote && !is_escaped;
                is_escaped = *c == '\\' && !is_escaped;
                is_end
            })
            .map(|(length, _)| start + length);
        let Some(end) = end else {
            rest = start;
            continue;
        };
        let text = &script[start..end];
        let follows_word = script[..at]
            .chars()
            .next_back()
            .is_some_and(char::is_alphanumeric);
        if quote == '\'' && (follows_word || text.contains('"')) {
            rest = start;
            continue;
        }
        if !is_named(&script[..at]) {
            found.push(text.to_owned());
        }
        rest = end + 1;
    }
    found
}

pub(super) fn holds(script: &str, body: &str) -> bool {
    let script = ["\\n", "\\r", "\\t"]
        .iter()
        .fold(script.to_owned(), |text, escape| text.replace(escape, " "));
    let script = letters(&script);
    let mut lines = body
        .lines()
        .map(letters)
        .filter(|line| !line.is_empty())
        .peekable();
    lines.peek().is_some() && lines.all(|line| script.contains(&line))
}
