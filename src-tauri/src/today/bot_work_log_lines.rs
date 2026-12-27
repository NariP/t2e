use chrono::NaiveDate;

const ARROWS: [&str; 2] = ["→", "=>"];
const RULE_MARKERS: [&str; 16] = [
    "금지",
    "지 말",
    "말 것",
    "않는다",
    "항상",
    "반드시",
    "절대",
    "제한",
    "규칙",
    "원칙",
    "교훈",
    "주의",
    "안 한다",
    "않기",
    "무조건",
    "다음부터",
];
const TEMPLATE_MARKERS: [&str; 5] = ["형식", "템플릿", "예시", "양식", "서식"];
const SOFT_MARKERS: [&str; 6] = ["말기", "선호", "피드백", "싫어", "원한다", "기본값"];
const RULE_WORDS: [&str; 10] = [
    "never", "always", "must", "lesson", "lessons", "rule", "rules", "template", "example",
    "format",
];
const RULE_PHRASES: [&str; 2] = ["do not", "don't"];
const COMPLETION_MARKERS: [&str; 12] = [
    "완료",
    "머지됨",
    "배포됨",
    "반영됨",
    "끝남",
    "진행 중",
    "진행중",
    "대기 중",
    "대기중",
    "보류",
    "in progress",
    "blocked",
];
const COMPLETION_WORDS: [&str; 5] = ["done", "merged", "shipped", "deployed", "blocked"];
const BRANCH_PREFIXES: [&str; 8] = [
    "feat/",
    "feature/",
    "fix/",
    "bugfix/",
    "hotfix/",
    "refactor/",
    "chore/",
    "release/",
];
const LEADING: usize = 20;
const STRONG_MARKERS: [&str; 10] = [
    "완료",
    "머지",
    "배포",
    "발송",
    "제출",
    "끝냄",
    "출시",
    "진행 중",
    "진행중",
    "미완",
];
const WEAK_MARKERS: [&str; 8] = [
    "확인", "저장", "보고", "대기", "확정", "반영", "종료", "마감",
];
const STATUS_WORDS: [&str; 12] = [
    "done",
    "merged",
    "deployed",
    "shipped",
    "released",
    "completed",
    "finished",
    "submitted",
    "reported",
    "pending",
    "fixed",
    "verified",
];
const STATUS_STARTS: [&str; 6] = [
    "남은 일",
    "미완",
    "결정 대기",
    "진행 중",
    "다음 할 일",
    "todo",
];

fn bare(line: &str) -> &str {
    let s = line.trim();
    ["- ", "* ", "• "]
        .iter()
        .find_map(|p| s.strip_prefix(p))
        .unwrap_or(s)
        .trim()
}

fn ascii_words(s: &str) -> Vec<String> {
    s.split(|c: char| !(c.is_ascii_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .map(str::to_ascii_lowercase)
        .collect()
}

fn digits_at(chars: &[char], at: usize, min: usize, max: usize) -> Option<(u32, usize)> {
    let mut end = at;
    while end < chars.len() && end - at < max && chars[end].is_ascii_digit() {
        end += 1;
    }
    if end - at < min || (end < chars.len() && chars[end].is_ascii_digit()) {
        return None;
    }
    let n: String = chars[at..end].iter().collect();
    Some((n.parse().ok()?, end))
}

fn boundary(c: Option<&char>) -> bool {
    c.is_none_or(|c| !(c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '-' | ':')))
}

fn iso_date(s: &str) -> Option<NaiveDate> {
    let chars: Vec<char> = s.chars().collect();
    (0..chars.len()).find_map(|i| {
        if i > 0 && !boundary(chars.get(i - 1)) {
            return None;
        }
        let (y, a) = digits_at(&chars, i, 4, 4)?;
        if chars.get(a) != Some(&'-') {
            return None;
        }
        let (m, b) = digits_at(&chars, a + 1, 2, 2)?;
        if chars.get(b) != Some(&'-') {
            return None;
        }
        let (d, c) = digits_at(&chars, b + 1, 2, 2)?;
        if !boundary(chars.get(c)) {
            return None;
        }
        NaiveDate::from_ymd_opt(y as i32, m, d)
    })
}

fn month_day(s: &str) -> Option<(u32, u32)> {
    let chars: Vec<char> = s.chars().collect();
    (0..chars.len()).find_map(|i| {
        if i > 0 && !boundary(chars.get(i - 1)) {
            return None;
        }
        let (m, a) = digits_at(&chars, i, 1, 2)?;
        let d = match chars.get(a) {
            Some('/') => {
                let (d, b) = digits_at(&chars, a + 1, 1, 2)?;
                boundary(chars.get(b)).then_some(d)?
            }
            Some('월') => {
                let start = if chars.get(a + 1) == Some(&' ') {
                    a + 2
                } else {
                    a + 1
                };
                let (d, b) = digits_at(&chars, start, 1, 2)?;
                (chars.get(b) == Some(&'일')).then_some(d)?
            }
            _ => return None,
        };
        ((1..=12).contains(&m) && (1..=31).contains(&d)).then_some((m, d))
    })
}

fn version(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    (0..chars.len()).any(|i| {
        matches!(chars[i], 'v' | 'V')
            && (i == 0 || !chars[i - 1].is_ascii_alphanumeric())
            && chars.get(i + 1).is_some_and(char::is_ascii_digit)
    })
}

fn task_id(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    let pr = (0..chars.len()).any(|i| {
        chars[i] == '#'
            && (i == 0 || !chars[i - 1].is_ascii_alphanumeric())
            && chars.get(i + 1).is_some_and(char::is_ascii_digit)
    });
    let hex = s.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| {
        (7..=40).contains(&w.len())
            && w.chars()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            && w.chars().any(|c| c.is_ascii_digit())
            && w.chars().any(|c| c.is_ascii_alphabetic())
    });
    let long_number = s
        .split(|c: char| !c.is_ascii_digit())
        .any(|w| w.len() >= 10);
    pr || hex || long_number
}

fn has_any(text: &str, markers: &[&str]) -> Option<String> {
    markers
        .iter()
        .find(|m| text.contains(*m))
        .map(|m| (*m).to_owned())
}

fn rule_marker(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    has_any(text, &RULE_MARKERS)
        .or_else(|| has_any(text, &TEMPLATE_MARKERS))
        .or_else(|| has_any(&lower, &RULE_PHRASES))
        .or_else(|| {
            let words = ascii_words(text);
            RULE_WORDS
                .iter()
                .find(|w| words.iter().any(|x| x == *w))
                .map(|w| (*w).to_owned())
        })
}

fn soft_marker(text: &str) -> Option<(String, bool)> {
    let found = has_any(text, &SOFT_MARKERS)?;
    let lead: String = text.chars().take(LEADING).collect();
    let leading = lead.contains(&found);
    Some((found, leading))
}

fn strong_status(text: &str) -> bool {
    let words = ascii_words(text);
    has_any(text, &STRONG_MARKERS).is_some()
        || STATUS_WORDS.iter().any(|w| words.iter().any(|x| x == w))
}

fn completion(text: &str) -> bool {
    let words = ascii_words(text);
    has_any(&text.to_lowercase(), &COMPLETION_MARKERS).is_some()
        || COMPLETION_WORDS
            .iter()
            .any(|w| words.iter().any(|x| x == w))
}

fn any_status(text: &str) -> bool {
    strong_status(text) || completion(text) || has_any(text, &WEAK_MARKERS).is_some()
}

fn dated(text: &str) -> bool {
    iso_date(text).is_some() || month_day(text).is_some()
}

fn label_instruction(text: &str) -> bool {
    let Some((label, rest)) = text.split_once(": ") else {
        return false;
    };
    let label = label.trim();
    let size = label.chars().count();
    let lower = label.to_lowercase();
    let is_named = (1..=20).contains(&size) && label.chars().any(char::is_alphabetic);
    let is_plain_label = !dated(label) && !version(label) && !task_id(label) && !ticket(label);
    let is_status_label = STATUS_STARTS.iter().any(|p| lower.starts_with(p));
    is_named && is_plain_label && !is_status_label && !rest.trim().is_empty() && !any_status(text)
}

fn tokens(text: &str) -> impl Iterator<Item = &str> {
    text.split_whitespace().map(|t| {
        t.trim_matches(|c: char| {
            matches!(
                c,
                ',' | '.' | ';' | ':' | '(' | ')' | '[' | ']' | '"' | '\'' | '`' | '“' | '”'
            )
        })
    })
}

fn ticket(text: &str) -> bool {
    text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-'))
        .any(|w| {
            let Some((head, number)) = w.split_once('-') else {
                return false;
            };
            (2..=10).contains(&head.len())
                && head.starts_with(|c: char| c.is_ascii_uppercase())
                && head
                    .chars()
                    .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
                && !number.is_empty()
                && number.chars().all(|c| c.is_ascii_digit())
        })
}

fn branch(text: &str) -> bool {
    tokens(text).any(|t| {
        BRANCH_PREFIXES
            .iter()
            .any(|p| t.starts_with(p) && t.len() > p.len())
    })
}

fn path(text: &str) -> bool {
    tokens(text).any(|t| {
        let Some((_, last)) = t.rsplit_once('/') else {
            return false;
        };
        let Some((stem, ext)) = last.rsplit_once('.') else {
            return false;
        };
        !t.contains("://")
            && !stem.is_empty()
            && (1..=5).contains(&ext.len())
            && ext.chars().all(|c| c.is_ascii_alphanumeric())
            && ext.chars().any(|c| c.is_ascii_alphabetic())
    })
}

fn quoted(text: &str) -> bool {
    [
        ('"', '"'),
        ('“', '”'),
        ('「', '」'),
        ('『', '』'),
        ('`', '`'),
    ]
    .iter()
    .any(|(open, close)| {
        text.split_once(*open)
            .and_then(|(_, rest)| rest.split_once(*close))
            .is_some_and(|(inside, _)| inside.trim().chars().count() >= 2)
    })
}

fn concrete(text: &str) -> Option<&'static str> {
    let found = [
        (version(text), "version"),
        (task_id(text), "task, commit or PR id"),
        (ticket(text), "ticket id"),
        (branch(text), "branch"),
        (path(text), "file path"),
        (quoted(text), "quoted title"),
    ];
    found.iter().find(|(on, _)| *on).map(|(_, n)| *n)
}

fn logged_change(text: &str) -> bool {
    dated(text) && (version(text) || task_id(text) || strong_status(text))
}

fn rule_reason(text: &str) -> Option<String> {
    if let Some(word) = rule_marker(text) {
        return Some(format!("rule or lesson marker \"{word}\""));
    }
    if let Some(arrow) = has_any(text, &ARROWS) {
        if !logged_change(text) {
            return Some(format!("rule marker \"{arrow}\""));
        }
    }
    if label_instruction(text) {
        return Some("rule: label and instruction without a status word".into());
    }
    match soft_marker(text) {
        Some((word, true)) => Some(format!("rule or lesson marker \"{word}\"")),
        _ => None,
    }
}

pub(crate) fn classify(line: &str) -> (bool, String) {
    let text = bare(line);
    if let Some(reason) = rule_reason(text) {
        return (false, reason);
    }
    let marker = soft_marker(text);
    let lower = text.to_lowercase();
    if STATUS_STARTS.iter().any(|p| lower.starts_with(p)) {
        return (true, "status line".into());
    }
    let date = dated(text);
    let strong = strong_status(text);
    let weak = has_any(text, &WEAK_MARKERS).is_some();
    let object = concrete(text);
    let finished = completion(text) && object.is_some();
    let signals = [
        (date, "date"),
        (version(text), "version"),
        (task_id(text), "task, commit or PR id"),
        (strong, "status word"),
        (weak && !strong, "check or decision word"),
    ];
    let mut found: Vec<String> = signals
        .iter()
        .filter(|(on, _)| *on)
        .map(|(_, n)| (*n).to_owned())
        .collect();
    let [_, ver, id, _, _] = signals.map(|(on, _)| on);
    let log = match &marker {
        Some(_) => strong && date && (id || ver),
        None => {
            (strong && (date || ver || id))
                || (weak && (date || id))
                || (id && (date || ver))
                || (date && ver)
                || finished
        }
    };
    if let (true, Some(what)) = (finished, object) {
        found.push(format!("status word with {what}"));
        found.dedup();
    }
    let reason = match (log, &marker, found.is_empty()) {
        (true, Some((word, _)), _) => {
            format!("{} outweigh the later \"{word}\"", found.join(" + "))
        }
        (true, None, _) => found.join(" + "),
        (false, Some((word, _)), _) => format!("rule or lesson marker \"{word}\""),
        (false, None, true) => "no work-log signal".into(),
        (false, None, false) => format!("only {}, kept as a fact", found.join(" + ")),
    };
    (log, reason)
}

#[cfg(test)]
#[path = "bot_work_log_lines_tests.rs"]
mod tests;
