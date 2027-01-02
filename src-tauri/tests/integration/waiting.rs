use std::time::{Duration, Instant};

const PATIENCE: Duration = Duration::from_secs(30);

pub fn until(what: &str, mut ready: impl FnMut() -> bool) {
    let limit = Instant::now() + PATIENCE;
    while !ready() {
        assert!(Instant::now() < limit, "still waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}
