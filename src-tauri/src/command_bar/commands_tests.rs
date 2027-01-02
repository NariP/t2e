use super::can_submit;
use crate::command_bar::{task::Task, Card, Current, Mode};

#[test]
fn a_follow_up_can_be_sent_after_the_panel_lost_focus() {
    for mode in [Mode::Input, Mode::Hud, Mode::Done, Mode::Error] {
        let bar = Current {
            mode,
            ..Default::default()
        };
        assert!(can_submit(&bar), "{mode:?}");
    }
    for mode in [Mode::Hidden, Mode::Approval] {
        let bar = Current {
            mode,
            ..Default::default()
        };
        assert!(!can_submit(&bar), "{mode:?}");
    }
    let busy = Current {
        mode: Mode::Hud,
        task: Task::Sending { shown: None },
        ..Default::default()
    };
    assert!(!can_submit(&busy));
    let answering = Current {
        mode: Mode::Input,
        card: Some(Card {
            id: "card".into(),
            since: std::time::Instant::now(),
            is_answering: true,
        }),
        ..Default::default()
    };
    assert!(!can_submit(&answering));
}
