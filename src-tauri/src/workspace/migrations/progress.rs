use super::{Migration, Up};
use std::cell::RefCell;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    Backup,
    Workspace,
    Attachments,
}

impl Stage {
    pub fn name(self) -> &'static str {
        match self {
            Self::Backup => "backup",
            Self::Workspace => "workspace",
            Self::Attachments => "attachments",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Event {
    /// Another process holds the upgrade lock and this one is waiting for it.
    Waiting,
    /// The stages this upgrade will go through, in order.
    Plan(Vec<Stage>),
    Begin(Stage),
}

type Observer = Box<dyn Fn(Event)>;

thread_local! {
    // The upgrade runs on the thread that opens the workspace, so only that thread's observer hears it.
    static OBSERVER: RefCell<Option<Observer>> = const { RefCell::new(None) };
}

pub struct Watching(());

impl Drop for Watching {
    fn drop(&mut self) {
        OBSERVER.with(|slot| slot.borrow_mut().take());
    }
}

/// Hears about upgrades started on this thread until the returned guard is dropped.
pub fn watch(observer: impl Fn(Event) + 'static) -> Watching {
    OBSERVER.with(|slot| *slot.borrow_mut() = Some(Box::new(observer)));
    Watching(())
}

pub(crate) fn report(event: Event) {
    OBSERVER.with(|slot| {
        if let Ok(slot) = slot.try_borrow() {
            if let Some(observer) = slot.as_ref() {
                observer(event);
            }
        }
    });
}

pub(super) fn stages(pending: &[Migration], backs_up: bool) -> Vec<Stage> {
    let splits = |migration: &Migration| matches!(migration.up, Up::MediaSplit);
    let mut stages = Vec::new();
    if backs_up {
        stages.push(Stage::Backup);
    }
    if pending.iter().any(|migration| !splits(migration)) {
        stages.push(Stage::Workspace);
    }
    if pending.iter().any(splits) {
        stages.push(Stage::Attachments);
    }
    stages
}
