use super::request::is_send_key;
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Action {
    Status,
    ListApps,
    ListWindows,
    Snapshot,
    Get,
    Launch,
    Click,
    DoubleClick,
    Press,
    SetValue,
    Type,
    Select,
    Check,
    Uncheck,
    Expand,
    Collapse,
    Scroll,
    Find,
    Open,
    Run,
}

const NAMES: &[(&str, Action)] = &[
    ("status", Action::Status),
    ("list_apps", Action::ListApps),
    ("list_windows", Action::ListWindows),
    ("snapshot", Action::Snapshot),
    ("get", Action::Get),
    ("launch", Action::Launch),
    ("click", Action::Click),
    ("double_click", Action::DoubleClick),
    ("press", Action::Press),
    ("set_value", Action::SetValue),
    ("type", Action::Type),
    ("select", Action::Select),
    ("check", Action::Check),
    ("uncheck", Action::Uncheck),
    ("expand", Action::Expand),
    ("collapse", Action::Collapse),
    ("scroll", Action::Scroll),
    ("find", Action::Find),
    ("open", Action::Open),
    ("run", Action::Run),
];

impl Action {
    pub(crate) fn of(args: &Value) -> Option<Self> {
        let name = match &args["action"] {
            Value::Null => "",
            action => action.as_str()?,
        };
        if name.is_empty() {
            return Some(Self::Status);
        }
        NAMES
            .iter()
            .find(|(known, _)| *known == name)
            .map(|(_, action)| *action)
    }

    pub(crate) fn only_reads(self) -> bool {
        match self {
            Self::Status | Self::ListApps | Self::ListWindows | Self::Snapshot | Self::Get => true,
            Self::Launch
            | Self::Click
            | Self::DoubleClick
            | Self::Press
            | Self::SetValue
            | Self::Type
            | Self::Select
            | Self::Check
            | Self::Uncheck
            | Self::Expand
            | Self::Collapse
            | Self::Scroll
            | Self::Find
            | Self::Open
            | Self::Run => false,
        }
    }

    pub(super) fn may_send(self, args: &Value) -> bool {
        match self {
            Self::Click | Self::DoubleClick | Self::Run => true,
            Self::Press => args["keys"].as_str().is_some_and(is_send_key),
            Self::Status
            | Self::ListApps
            | Self::ListWindows
            | Self::Snapshot
            | Self::Get
            | Self::Launch
            | Self::SetValue
            | Self::Type
            | Self::Select
            | Self::Check
            | Self::Uncheck
            | Self::Expand
            | Self::Collapse
            | Self::Scroll
            | Self::Find
            | Self::Open => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_table_matches_what_the_tool_declares() {
        let declared: Value =
            serde_json::from_str(include_str!("../../declarations/core-tools.json")).unwrap();
        let desktop = declared
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["name"] == "desktop")
            .unwrap();
        let description = desktop["description"].as_str().unwrap();
        let listed = description
            .strip_prefix("desktop:{action:")
            .and_then(|rest| rest.split(',').next())
            .unwrap();
        let sorted = |mut names: Vec<String>| {
            names.sort();
            names
        };
        assert_eq!(
            sorted(listed.split('|').map(str::to_owned).collect()),
            sorted(NAMES.iter().map(|(name, _)| (*name).to_owned()).collect())
        );
        let reads = NAMES
            .iter()
            .filter(|(_, action)| action.only_reads())
            .map(|(name, _)| *name);
        assert_eq!(
            desktop["readOnlyActions"],
            json!(std::iter::once("").chain(reads).collect::<Vec<_>>())
        );
        for (name, action) in NAMES {
            assert_eq!(Action::of(&json!({"action":name})), Some(*action));
        }
        assert_eq!(Action::of(&json!({})), Some(Action::Status));
        assert_eq!(Action::of(&json!({"action":"erase"})), None);
        assert_eq!(Action::of(&json!({"action":7})), None);
    }
}
