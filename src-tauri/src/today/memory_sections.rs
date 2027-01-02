use serde::{Deserialize, Serialize};

pub const LINES_MAX_CHARS: usize = 8000;
pub const LESSONS_MAX: usize = 30;
pub const LESSONS_MAX_CHARS: usize = 3000;
pub const LESSON_MAX_CHARS: usize = 300;

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "BotMemory"))]
#[derive(Serialize, Deserialize, Default, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Memory {
    pub soul: Vec<String>,
    pub facts: Vec<String>,
    pub do_not: Vec<String>,
    pub lessons: Vec<Lesson>,
    pub other: Vec<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Lesson {
    pub key: String,
    pub text: String,
    #[serde(alias = "source")]
    pub origin: String,
    pub updated_at: i64,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Slot {
    Soul,
    Facts,
    DoNot,
    Lessons,
    Other,
}

const LINE_SLOTS: [Slot; 4] = [Slot::Other, Slot::Soul, Slot::Facts, Slot::DoNot];
const HEADINGS: [(Slot, &str); 3] = [
    (Slot::Soul, "SOUL"),
    (Slot::Facts, "Curated Facts"),
    (Slot::DoNot, "Do-Not Rules"),
];

impl Slot {
    pub fn parse(name: &str) -> Result<Self, String> {
        match name {
            "soul" => Ok(Self::Soul),
            "facts" => Ok(Self::Facts),
            "doNot" => Ok(Self::DoNot),
            "lessons" => Ok(Self::Lessons),
            "other" => Ok(Self::Other),
            _ => Err("section is soul, facts, doNot, lessons or other.".into()),
        }
    }
}

fn heading(line: &str) -> Option<Slot> {
    let key = line
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    match key.as_str() {
        "## soul" => Some(Slot::Soul),
        "## curated facts" | "## facts" => Some(Slot::Facts),
        "## do-not rules" | "## do-not" | "## donot" => Some(Slot::DoNot),
        "## lessons" => Some(Slot::Lessons),
        "## open threads" | "## 기타" | "## other" => Some(Slot::Other),
        _ => None,
    }
}

pub fn line(raw: &str) -> Result<&str, String> {
    let s = raw.trim();
    if s.is_empty() || s.contains(['\n', '\r']) || s.chars().count() > LINES_MAX_CHARS {
        return Err("Provide one nonempty memory line.".into());
    }
    if heading(s).is_some() {
        return Err("A memory line cannot be a section heading; use section instead.".into());
    }
    Ok(s)
}

pub fn lesson_key(text: &str) -> String {
    let words: Vec<String> = text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(8)
        .map(str::to_lowercase)
        .collect();
    let key: String = words.join("-").chars().take(60).collect();
    if key.is_empty() {
        crate::sha256_hex(text.as_bytes())[..12].to_owned()
    } else {
        key
    }
}

impl Memory {
    pub fn lines(&self, slot: Slot) -> Option<&Vec<String>> {
        match slot {
            Slot::Soul => Some(&self.soul),
            Slot::Facts => Some(&self.facts),
            Slot::DoNot => Some(&self.do_not),
            Slot::Other => Some(&self.other),
            Slot::Lessons => None,
        }
    }

    pub fn lines_mut(&mut self, slot: Slot) -> Option<&mut Vec<String>> {
        match slot {
            Slot::Soul => Some(&mut self.soul),
            Slot::Facts => Some(&mut self.facts),
            Slot::DoNot => Some(&mut self.do_not),
            Slot::Other => Some(&mut self.other),
            Slot::Lessons => None,
        }
    }

    pub fn all_lines(&self) -> Vec<(Slot, usize, &String)> {
        LINE_SLOTS
            .iter()
            .flat_map(|slot| {
                self.lines(*slot)
                    .into_iter()
                    .flatten()
                    .enumerate()
                    .map(move |(i, l)| (*slot, i, l))
            })
            .collect()
    }

    pub fn parse(text: &str, prior: &[Lesson], now: i64) -> Self {
        let mut memory = Self::default();
        let mut slot = Slot::Other;
        for raw in text.lines() {
            if let Some(next) = heading(raw) {
                slot = next;
                continue;
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            match memory.lines_mut(slot) {
                Some(lines) => lines.push(trimmed.to_owned()),
                None => {
                    let text = trimmed.strip_prefix("- ").unwrap_or(trimmed).trim();
                    let kept = prior.iter().find(|l| l.text == text).cloned();
                    memory.lessons.push(kept.unwrap_or_else(|| Lesson {
                        key: lesson_key(text),
                        text: text.to_owned(),
                        origin: "user".into(),
                        updated_at: now,
                    }));
                }
            }
        }
        memory
    }

    fn line_parts(&self) -> Vec<String> {
        let mut parts = vec![];
        if !self.other.is_empty() {
            parts.push(self.other.join("\n"));
        }
        for (slot, title) in HEADINGS {
            let lines = self.lines(slot).into_iter().flatten().cloned();
            let body = lines.collect::<Vec<_>>();
            if !body.is_empty() {
                parts.push(format!("## {title}\n{}", body.join("\n")));
            }
        }
        parts
    }

    pub fn line_chars(&self) -> usize {
        self.line_parts().join("\n\n").chars().count()
    }

    pub fn render(&self) -> String {
        let mut parts = self.line_parts();
        if !self.lessons.is_empty() {
            let body: Vec<String> = self
                .lessons
                .iter()
                .map(|l| format!("- {}", l.text))
                .collect();
            parts.push(format!("## Lessons\n{}", body.join("\n")));
        }
        parts.join("\n\n")
    }

    pub fn check(&self) -> Result<(), String> {
        let used = self.line_chars();
        if used > LINES_MAX_CHARS {
            return Err(format!(
                "Bot memory lines are limited to {LINES_MAX_CHARS} characters (now {used})."
            ));
        }
        let lessons: usize = self.lessons.iter().map(|l| l.text.chars().count()).sum();
        if self.lessons.len() > LESSONS_MAX || lessons > LESSONS_MAX_CHARS {
            return Err(format!(
                "Lessons are limited to {LESSONS_MAX} records and {LESSONS_MAX_CHARS} characters."
            ));
        }
        Ok(())
    }

    pub fn upsert_lesson(
        &mut self,
        key: &str,
        text: &str,
        source: &str,
        now: i64,
    ) -> Result<(), String> {
        let key = key.trim();
        let text = line(text)?;
        if key.is_empty() || key.chars().count() > 80 {
            return Err("Give each lesson a short key (1-80 characters).".into());
        }
        if text.chars().count() > LESSON_MAX_CHARS {
            return Err(format!(
                "A lesson is at most {LESSON_MAX_CHARS} characters."
            ));
        }
        self.lessons.retain(|l| l.key != key);
        self.lessons.push(Lesson {
            key: key.into(),
            text: text.into(),
            origin: source.into(),
            updated_at: now,
        });
        let total = |all: &[Lesson]| all.iter().map(|l| l.text.chars().count()).sum::<usize>();
        while self.lessons.len() > LESSONS_MAX || total(&self.lessons) > LESSONS_MAX_CHARS {
            let oldest = self
                .lessons
                .iter()
                .enumerate()
                .min_by_key(|(i, l)| (l.updated_at, *i))
                .map(|(i, _)| i)
                .unwrap_or(0);
            self.lessons.remove(oldest);
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "memory_sections_tests.rs"]
mod tests;
