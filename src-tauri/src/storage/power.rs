use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SleepSettings {
    pub during_work: bool,
    pub window: Option<Window>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "SleepWindow"))]
pub struct Window {
    pub start: u16,
    pub end: u16,
}
#[derive(Debug, PartialEq, Eq, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "SleepMode"))]
pub enum Mode {
    Off,
    Mac,
    Display,
}
impl Window {
    pub fn valid(&self) -> bool {
        self.start < 1440 && self.end < 1440 && self.start != self.end
    }
    fn contains(&self, minute: u16) -> bool {
        if self.start < self.end {
            (self.start..self.end).contains(&minute)
        } else {
            minute >= self.start || minute < self.end
        }
    }
}
impl Default for SleepSettings {
    fn default() -> Self {
        Self {
            during_work: true,
            window: None,
        }
    }
}
impl SleepSettings {
    pub fn mode(&self, minute: u16, jobs: usize) -> Mode {
        if self.during_work && jobs > 0 || self.window.as_ref().is_some_and(|w| w.contains(minute))
        {
            Mode::Mac
        } else {
            Mode::Off
        }
    }
}
