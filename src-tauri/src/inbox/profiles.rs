use super::{Result, Source};
use serde::Deserialize;
use std::{collections::BTreeMap, sync::LazyLock};

mod declarations {
    include!("../../declarations/services/index.rs");

    pub(super) fn contains(service: &str) -> bool {
        BUILT_INS.iter().any(|raw| {
            let value =
                serde_json::from_str::<serde_json::Value>(raw).expect("Invalid built-in service");
            value["id"] == service || value["inboxService"] == service
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum TargetRule {
    Any,
    NoWhitespace,
    Uuid,
    Token,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::inbox) struct Profile {
    mode: String,
    shared_routing: String,
    bucket_policy: BucketPolicy,
    pub analyze: bool,
    pub calendar_snapshot: bool,
    pub mention_stabilization: bool,
    pub tracks_own_replies: bool,
    pub legacy_unread: bool,
    pub classification: Option<Classification>,
    target_rule: TargetRule,
    read_only: bool,
    required_read_action: Option<String>,
    validation_message: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BucketPolicy {
    score_threshold: u8,
    empty_target_score_threshold: Option<u8>,
    use_analysis_label: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::inbox) struct Classification {
    pub prompt_rules: Vec<String>,
    pub labels: Vec<Label>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::inbox) struct Label {
    pub id: String,
    pub score: u8,
    pub reply: bool,
    pub skip_summary: bool,
}

static PROFILES: LazyLock<BTreeMap<String, Profile>> = LazyLock::new(|| {
    let profiles: BTreeMap<String, Profile> =
        serde_json::from_str(include_str!("../../declarations/inbox-profiles.json"))
            .expect("Invalid inbox profiles");
    let fallback = &profiles["generic"];
    assert!(!fallback.analyze && !fallback.calendar_snapshot && fallback.shared_routing == "none");
    for profile in profiles.values() {
        assert!(matches!(
            profile.mode.as_str(),
            "talk" | "mail" | "comment" | "schedule" | "alert"
        ));
        assert!(matches!(
            profile.shared_routing.as_str(),
            "none" | "account" | "accountAndTarget"
        ));
        assert!(profile.bucket_policy.score_threshold <= 100);
        assert!(profile
            .bucket_policy
            .empty_target_score_threshold
            .is_none_or(|limit| limit <= 100));
        assert!(!profile.bucket_policy.use_analysis_label || profile.analyze);
        assert!(!profile.calendar_snapshot || profile.read_only);
        assert!(!profile.legacy_unread || profile.read_only);
        assert_eq!(profile.analyze, profile.classification.is_some());
        if let Some(c) = &profile.classification {
            assert!(!c.prompt_rules.is_empty() && !c.labels.is_empty());
            assert!(c
                .prompt_rules
                .iter()
                .all(|line| line.is_ascii() && !line.trim().is_empty()));
            let mut ids = std::collections::HashSet::new();
            assert!(c
                .labels
                .iter()
                .all(|l| l.score <= 100 && !l.id.is_empty() && ids.insert(&l.id)));
        }
    }
    profiles
});

pub(in crate::inbox) fn get(service: &str) -> &'static Profile {
    PROFILES.get(service).unwrap_or(&PROFILES["generic"])
}

pub(super) fn known(service: &str) -> bool {
    PROFILES.contains_key(service) || declarations::contains(service)
}

impl Profile {
    pub(super) fn validate_source(&self, source: &Source) -> Result<()> {
        let target = &source.target;
        let valid = match self.target_rule {
            TargetRule::Any => true,
            TargetRule::NoWhitespace => !target.chars().any(char::is_whitespace),
            TargetRule::Uuid => uuid::Uuid::parse_str(target).is_ok(),
            TargetRule::Token => {
                !target.is_empty()
                    && target
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            }
        };
        if !valid
            || (self.read_only && source.reply_action.is_some())
            || self
                .required_read_action
                .as_ref()
                .is_some_and(|a| a != &source.read_action)
        {
            return Err(self
                .validation_message
                .as_deref()
                .unwrap_or("Invalid notification source settings.")
                .into());
        }
        Ok(())
    }
}
