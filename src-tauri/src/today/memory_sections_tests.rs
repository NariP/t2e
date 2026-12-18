use super::*;

#[test]
fn legacy_free_text_is_kept_as_other_and_known_headings_fill_their_slots() {
    let legacy = "Check PR status first\n\n## SOUL\nCalm\n## Curated Facts\n### Identity\nPlanner\n## Do-Not Rules\nNever deploy on Friday\n## Open Threads\nFollow up on invoices\n## Notes\nLoose note";
    let memory = Memory::parse(legacy, &[], 10);
    assert_eq!(memory.soul, ["Calm"]);
    assert_eq!(memory.facts, ["### Identity", "Planner"]);
    assert_eq!(memory.do_not, ["Never deploy on Friday"]);
    assert_eq!(
        memory.other,
        [
            "Check PR status first",
            "Follow up on invoices",
            "## Notes",
            "Loose note"
        ]
    );
    assert!(memory.lessons.is_empty());
}

#[test]
fn rendering_puts_other_first_without_a_heading_and_parses_back_to_the_same_sections() {
    let mut memory = Memory {
        soul: vec!["Calm".into()],
        facts: vec!["Uses the staging account".into()],
        do_not: vec![],
        lessons: vec![],
        other: vec!["Review on Monday".into()],
    };
    memory
        .upsert_lesson(
            "cli-first",
            "Use the logged-in CLI before vault tokens",
            "bot",
            5,
        )
        .unwrap();
    let text = memory.render();
    assert_eq!(
        text,
        "Review on Monday\n\n## SOUL\nCalm\n\n## Curated Facts\nUses the staging account\n\n## Lessons\n- Use the logged-in CLI before vault tokens"
    );
    assert_eq!(Memory::parse(&text, &memory.lessons, 99), memory);
    let only_other = Memory {
        other: vec!["a".into(), "b".into()],
        ..Memory::default()
    };
    assert_eq!(only_other.render(), "a\nb");
}

#[test]
fn lessons_are_records_replaced_by_key_with_their_own_budget() {
    let mut memory = Memory::default();
    memory
        .upsert_lesson("deploy", "Deploy after tests", "bot", 1)
        .unwrap();
    memory
        .upsert_lesson(
            "deploy",
            "Deploy only after the full test run",
            "feedback",
            2,
        )
        .unwrap();
    assert_eq!(memory.lessons.len(), 1);
    assert_eq!(
        memory.lessons[0].text,
        "Deploy only after the full test run"
    );
    assert_eq!(memory.lessons[0].source, "feedback");
    assert_eq!(memory.lessons[0].updated_at, 2);
    assert!(memory
        .upsert_lesson("long", &"x".repeat(LESSON_MAX_CHARS + 1), "bot", 3)
        .is_err());
    for n in 0..LESSONS_MAX + 5 {
        memory
            .upsert_lesson(
                &format!("k{n}"),
                &format!("lesson {n}"),
                "bot",
                10 + n as i64,
            )
            .unwrap();
    }
    assert_eq!(memory.lessons.len(), LESSONS_MAX);
    assert!(memory
        .lessons
        .iter()
        .all(|l| l.key != "deploy" && l.key != "k0"));
    let total: usize = memory.lessons.iter().map(|l| l.text.chars().count()).sum();
    assert!(total <= LESSONS_MAX_CHARS);
    memory.facts = vec!["y".repeat(LINES_MAX_CHARS - 100)];
    assert!(
        memory.check().is_ok(),
        "lessons do not count against the line budget"
    );
}

#[test]
fn a_lesson_written_as_text_keeps_its_record_or_gets_a_stable_key() {
    let prior = vec![Lesson {
        key: "cli-first".into(),
        text: "Use the CLI".into(),
        source: "bot".into(),
        updated_at: 4,
    }];
    let memory = Memory::parse(
        "## Lessons\n- Use the CLI\n- Ask before sending",
        &prior,
        50,
    );
    assert_eq!(memory.lessons[0], prior[0]);
    assert_eq!(memory.lessons[1].source, "user");
    assert_eq!(memory.lessons[1].updated_at, 50);
    assert_eq!(memory.lessons[1].key, lesson_key("Ask before sending"));
    assert_eq!(
        lesson_key("Ask before sending"),
        lesson_key("ask  before Sending!")
    );
}

#[test]
fn slot_names_are_the_json_section_values_and_headings_cannot_be_smuggled_in_lines() {
    for (name, slot) in [
        ("soul", Slot::Soul),
        ("facts", Slot::Facts),
        ("doNot", Slot::DoNot),
        ("lessons", Slot::Lessons),
        ("other", Slot::Other),
    ] {
        assert!(Slot::parse(name).unwrap() == slot);
    }
    assert!(Slot::parse("openThreads").is_err());
    assert!(line("## SOUL").is_err());
    assert!(line("## Notes").is_ok());
    assert!(line("two\nlines").is_err());
}
