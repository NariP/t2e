use super::Result;
use serde::Deserialize;
use serde_json::Value;

const PLAIN: usize = 400;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Brief {
    title: String,
    #[serde(default)]
    question: String,
    goal: String,
    steps: Vec<String>,
    #[serde(default)]
    background: Vec<String>,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    avoid: Vec<String>,
    #[serde(default)]
    done_when: Vec<String>,
    #[serde(default)]
    report: Vec<String>,
    grants: Option<Vec<String>>,
    #[serde(default)]
    refs: Vec<String>,
}

#[derive(Debug)]
pub(super) struct Task {
    pub title: Option<String>,
    pub text: String,
    pub grants: Option<Vec<String>>,
    pub refs: Vec<String>,
}

fn clean_grants(raw: &[String]) -> Result<Vec<String>> {
    if raw.len() > 8 {
        return Err("grants supports up to 8 entries.".into());
    }
    let mut out = Vec::new();
    for entry in raw {
        let item = entry.trim();
        if item.is_empty() {
            continue;
        }
        if !matches!(item, "merge" | "ff_merge") {
            return Err(format!(
                "Unsupported brief.grants item: {item}. Use merge or ff_merge."
            ));
        }
        if !out.iter().any(|existing| existing == item) {
            out.push(item.to_owned());
        }
    }
    Ok(out)
}

fn clean_refs(raw: &[String]) -> Result<Vec<String>> {
    if raw.len() > 20 {
        return Err("refs supports up to 20 entries.".into());
    }
    let mut out = Vec::new();
    for entry in raw {
        let item = entry.split_whitespace().collect::<Vec<_>>().join(" ");
        if item.is_empty() {
            continue;
        }
        if item.chars().count() > 120 {
            return Err("Each refs item must be at most 120 characters.".into());
        }
        if !out.iter().any(|existing| existing == &item) {
            out.push(item);
        }
    }
    Ok(out)
}

fn string_list(value: &Value) -> Result<Vec<String>> {
    if value.is_null() {
        return Ok(vec![]);
    }
    let arr = value
        .as_array()
        .ok_or_else(|| "Expected an array of strings.".to_owned())?;
    arr.iter()
        .map(|item| {
            item.as_str()
                .map(str::to_owned)
                .ok_or_else(|| "Expected string items.".to_owned())
        })
        .collect()
}

fn one_line(text: &str, limit: usize, name: &str) -> Result<String> {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() || text.chars().count() > limit {
        return Err(format!("brief.{name} needs 1 to {limit} characters."));
    }
    Ok(text)
}

fn section(out: &mut String, heading: &str, items: &[String], numbered: bool) {
    let items = items.iter().map(|i| i.trim()).filter(|i| !i.is_empty());
    for (index, item) in items.enumerate() {
        if index == 0 {
            out.push_str(&format!("\n\n## {heading}"));
        }
        let mark = if numbered {
            format!("{}.", index + 1)
        } else {
            "-".to_owned()
        };
        out.push_str(&format!("\n{mark} {}", item.replace('\n', "\n  ")));
    }
}

pub(super) fn read(args: &Value, language: crate::language::Language) -> Result<Task> {
    if args["brief"].is_null() {
        let text = args["prompt"].as_str().unwrap_or("").to_owned();
        if text.chars().count() > PLAIN {
            return Err(format!("Nothing was started. prompt is only for up to {PLAIN} characters. Send the same work as brief:{{title,question,goal,steps,background?,files?,avoid?,doneWhen?,report?,grants?,refs?}} with the same requestId."));
        }
        let grants = if args["grants"].is_null() {
            None
        } else {
            Some(clean_grants(&string_list(&args["grants"])?)?)
        };
        let refs = clean_refs(&string_list(&args["refs"])?)?;
        return Ok(Task {
            title: None,
            text,
            grants,
            refs,
        });
    }
    let brief: Brief = serde_json::from_value(args["brief"].clone()).map_err(|e| {
        format!("Nothing was started. brief is {{title,question,goal,steps}} plus optional lists background, files, avoid, doneWhen, report, grants and refs: {e}")
    })?;
    if brief.steps.iter().all(|step| step.trim().is_empty()) {
        return Err("brief.steps needs at least one action.".into());
    }
    let grants = match brief.grants.as_ref() {
        Some(list) => Some(clean_grants(list)?),
        None => None,
    };
    let refs = clean_refs(&brief.refs)?;
    let question = one_line(&brief.question, 300, "question").map_err(|e| {
        format!("Nothing was started. {e} Put the user's question or request there, verbatim or shortened.")
    })?;
    let mut text = one_line(&brief.goal, 300, "goal")?;
    let names = [
        language.text("Answer first", "먼저 답할 질문"),
        language.text("Background", "배경"),
        language.text("Steps", "할 일"),
        language.text("Files", "파일"),
        language.text("Do not", "하지 말 것"),
        language.text("Done when", "완료 기준"),
        language.text("Report", "보고"),
    ];
    let first=language.text(
    "As soon as you have the answer, report it with task_result {status:\"partial\",lead,items:[{label,detail}],plan?,evidence,evidenceKind,basis,remaining} before the remaining steps. Do not put a prose paragraph in answer; put a 1-2 sentence conclusion in lead and structured facts in items (1..12 label/detail pairs). evidenceKind is direct when a source directly records the asked fact and inferred when a related fact stands in; basis names that source or what the inference rests on.",
"답을 얻는 즉시 남은 일보다 먼저 task_result {status:\"partial\",lead,items:[{label,detail}],plan?,evidence,evidenceKind,basis,remaining}로 보고한다. answer에 줄글을 쓰지 말고 1~2문장 결론을 lead에, 항목별 핵심은 items(label·detail, 1~12개)에 나눠 적는다. 물은 사실을 직접 기록한 출처가 있으면 evidenceKind는 direct, 비슷한 다른 사실로 짐작했으면 inferred(추정)이고 basis에 그 출처나 근거를 적는다.",
);
    text.push_str(&format!("\n\n## {}\n{question}\n{first}", names[0]));
    for (heading, items, numbered) in [
        (names[1], &brief.background, false),
        (names[2], &brief.steps, true),
        (names[3], &brief.files, false),
        (names[4], &brief.avoid, false),
        (names[5], &brief.done_when, false),
        (names[6], &brief.report, false),
    ] {
        section(&mut text, heading, items, numbered);
    }
    Ok(Task {
        title: Some(one_line(&brief.title, 60, "title")?),
        text,
        grants,
        refs,
    })
}

#[cfg(test)]
mod tests {
    use super::read;
    use crate::language::Language;
    use serde_json::json;

    #[test]
    fn a_brief_becomes_a_titled_message_with_sections() {
        let task = read(&json!({"brief":{
            "title":"컷 재구성","question":"85컷으로 나눌 수 있어?","goal":"스토리보드를 85컷으로 고친다.",
            "steps":["표를 나눈다","길이를 적는다"],"avoid":["렌더 실행"],"files":[]
        }}),Language::Korean)
        .unwrap();
        assert_eq!(task.title.as_deref(), Some("컷 재구성"));
        assert_eq!(
            task.text,
            "스토리보드를 85컷으로 고친다.\n\n## 먼저 답할 질문\n85컷으로 나눌 수 있어?\n답을 얻는 즉시 남은 일보다 먼저 task_result {status:\"partial\",lead,items:[{label,detail}],plan?,evidence,evidenceKind,basis,remaining}로 보고한다. answer에 줄글을 쓰지 말고 1~2문장 결론을 lead에, 항목별 핵심은 items(label·detail, 1~12개)에 나눠 적는다. 물은 사실을 직접 기록한 출처가 있으면 evidenceKind는 direct, 비슷한 다른 사실로 짐작했으면 inferred(추정)이고 basis에 그 출처나 근거를 적는다.\n\n## 할 일\n1. 표를 나눈다\n2. 길이를 적는다\n\n## 하지 말 것\n- 렌더 실행"
        );
    }

    #[test]
    fn long_plain_text_and_incomplete_briefs_do_not_start() {
        assert!(read(&json!({"prompt":"Fix the typo"}), Language::English).is_ok());
        assert!(read(&json!({"prompt":"a".repeat(401)}), Language::English).is_err());
        for brief in [
            json!({"title":"a","question":"q","goal":"b"}),
            json!({"title":"a","question":"q","goal":"b","steps":[" "]}),
            json!({"title":"","question":"q","goal":"b","steps":["c"]}),
            json!({"title":"a","question":"q","goal":"b","steps":["c"],"notes":"d"}),
            json!({"title":"a","goal":"b","steps":["c"]}),
            json!({"title":"a","question":" ","goal":"b","steps":["c"]}),
            json!({"title":"a","question":"q".repeat(301),"goal":"b","steps":["c"]}),
        ] {
            assert!(read(&json!({"brief":brief}), Language::English).is_err());
        }
        assert!(read(
            &json!({"prompt":"Fix","grants":["publish"]}),
            Language::English
        )
        .is_err());
        let with_env = read(
            &json!({"brief":{
                "title":"배포","question":"됐어?","goal":"확인한다",
                "steps":["조회"],"grants":["ff_merge"],"refs":["commit:abc123"]
            }}),
            Language::Korean,
        )
        .unwrap();
        assert_eq!(with_env.grants, Some(vec!["ff_merge".to_owned()]));
        assert_eq!(with_env.refs, vec!["commit:abc123".to_owned()]);
        assert!(!with_env.text.contains("[t2e-envelope]"));
    }
}

#[test]
fn remaining_copy_brief_uses_the_display_language_for_a_shared_task() {
    use crate::language::Language;
    for (lang, heading) in [
        (Language::English, "## Answer first"),
        (Language::Korean, "## 먼저 답할 질문"),
    ] {
        let task=read(&serde_json::json!({"brief":{"title":"Check","goal":"기록 확인","question":"Why?","steps":["Read"],"files":[]}}),lang).unwrap();
        assert!(task.text.contains(heading), "{}", task.text);
    }
}
