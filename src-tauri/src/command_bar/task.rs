use super::Work;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) enum Task {
    #[default]
    Idle,
    Sending {
        shown: Option<Work>,
    },
    Following {
        work: Work,
        next: Option<Work>,
    },
    Opened {
        work: Work,
        request: String,
    },
    Failed {
        work: Option<Work>,
        reason: String,
    },
}

impl Task {
    fn following(work: Option<Work>) -> Self {
        work.map_or(Self::Idle, |work| Self::Following { work, next: None })
    }

    pub(super) fn work(&self) -> Option<&Work> {
        match self {
            Self::Idle => None,
            Self::Sending { shown: work } | Self::Failed { work, .. } => work.as_ref(),
            Self::Following { work, .. } | Self::Opened { work, .. } => Some(work),
        }
    }

    pub(super) fn next(&self) -> Option<&Work> {
        match self {
            Self::Following { next, .. } => next.as_ref(),
            Self::Idle | Self::Sending { .. } | Self::Opened { .. } | Self::Failed { .. } => None,
        }
    }

    pub(super) fn failure(&self) -> Option<&str> {
        match self {
            Self::Failed { reason, .. } => Some(reason),
            Self::Idle | Self::Sending { .. } | Self::Following { .. } | Self::Opened { .. } => {
                None
            }
        }
    }

    pub(super) fn opened_at_once(&self) -> Option<&str> {
        match self {
            Self::Opened { request, .. } => Some(request),
            Self::Idle | Self::Sending { .. } | Self::Following { .. } | Self::Failed { .. } => {
                None
            }
        }
    }

    pub(super) fn is_sending(&self) -> bool {
        matches!(self, Self::Sending { .. })
    }

    pub(super) fn takes_a_request(&self) -> bool {
        !self.is_sending() && self.next().is_none()
    }

    pub(super) fn send(&mut self) -> Option<Work> {
        let shown = self.work().cloned();
        *self = Self::Sending {
            shown: shown.clone(),
        };
        shown
    }

    pub(super) fn show(&mut self, work: Work) {
        *self = Self::Sending { shown: Some(work) };
    }

    pub(super) fn sent(&mut self) {
        if let Self::Sending { shown } = self {
            *self = Self::following(shown.take());
        }
    }

    pub(super) fn queued(&mut self, next: Work) {
        *self = match self.work().cloned() {
            Some(work) => Self::Following {
                work,
                next: Some(next),
            },
            None => Self::following(Some(next)),
        };
    }

    pub(super) fn opened(&mut self, work: Work, request: String) {
        *self = Self::Opened { work, request };
    }

    pub(super) fn not_started(&mut self, reason: String) {
        *self = Self::Failed { work: None, reason };
    }

    pub(super) fn drop_next(&mut self) {
        if let Self::Following { next, .. } = self {
            *next = None;
        }
    }

    pub(super) fn lost_next(&mut self, reason: String) {
        if self.next().is_some() {
            *self = Self::Failed {
                work: self.work().cloned(),
                reason,
            };
        }
    }

    pub(super) fn go_on_to_next(&mut self) -> bool {
        let next = self.next().cloned();
        let goes_on = next.is_some();
        if goes_on {
            *self = Self::following(next);
        }
        goes_on
    }

    pub(super) fn forget(&mut self) {
        *self = if self.is_sending() {
            Self::Sending { shown: None }
        } else {
            Self::Idle
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn work(request: &str) -> Work {
        Work {
            session_id: "session".into(),
            request: request.into(),
        }
    }

    fn following(request: &str) -> Task {
        Task::following(Some(work(request)))
    }

    #[test]
    fn a_first_request_is_shown_while_it_starts_and_followed_after() {
        let mut task = Task::default();
        assert!(task.takes_a_request());
        assert_eq!(task.send(), None);
        assert!(!task.takes_a_request());
        task.show(work("one"));
        assert!(task.is_sending());
        assert_eq!(task.work(), Some(&work("one")));
        task.sent();
        assert_eq!(task, following("one"));

        assert_eq!(task.send(), Some(work("one")));
        task.show(work("two"));
        task.not_started("no runner".into());
        assert_eq!((task.work(), task.failure()), (None, Some("no runner")));
        assert!(task.takes_a_request());
        task.send();
        assert_eq!(task.failure(), None);
        task.sent();
        assert_eq!(task, Task::Idle);
    }

    #[test]
    fn a_request_sent_during_a_run_waits_and_then_takes_its_place() {
        let mut task = following("one");
        task.send();
        task.queued(work("two"));
        assert_eq!(
            (task.work(), task.next()),
            (Some(&work("one")), Some(&work("two")))
        );
        assert!(!task.takes_a_request() && !task.is_sending());
        let waiting = task.clone();
        assert!(task.go_on_to_next());
        assert_eq!(task, following("two"));
        assert!(!task.go_on_to_next());

        task = waiting.clone();
        task.drop_next();
        assert_eq!(task, following("one"));
        task.lost_next("nothing waited".into());
        assert_eq!(task, following("one"));

        task = waiting;
        task.lost_next("lost".into());
        assert_eq!(
            (task.work(), task.failure()),
            (Some(&work("one")), Some("lost"))
        );

        task = Task::Sending { shown: None };
        task.queued(work("two"));
        assert_eq!(task, following("two"));
    }

    #[test]
    fn a_missing_conversation_or_a_new_request_leaves_nothing_behind() {
        let mut task = Task::default();
        task.send();
        task.opened(work("one"), "open notes".into());
        assert_eq!(task.opened_at_once(), Some("open notes"));
        assert_eq!(task.send(), Some(work("one")));
        assert_eq!(task.opened_at_once(), None);
        task.forget();
        assert_eq!(task, Task::Sending { shown: None });
        task = following("one");
        task.sent();
        assert_eq!(task, following("one"));
        task.forget();
        assert_eq!(task, Task::Idle);
    }
}
