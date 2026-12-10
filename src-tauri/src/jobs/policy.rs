use crate::onboarding::RunnerId;

#[derive(Clone, Copy)]
pub(super) struct Active {
    pub runner: RunnerId,
    pub delegated: bool,
    pub started: i64,
}
#[derive(Default)]
pub(super) struct Policy {}
fn index(id: RunnerId) -> usize {
    match id {
        RunnerId::Claude => 0,
        RunnerId::Codex => 1,
        RunnerId::Gemini => 2,
    }
}
impl Policy {
    pub fn long_seats(&self, jobs: &[Active], now: i64) -> Vec<bool> {
        let mut long = vec![false; jobs.len()];
        let mut occupied = [0usize; 3];
        let mut total = 0;
        let mut candidates: Vec<_> = jobs
            .iter()
            .enumerate()
            .filter(|(_, a)| a.delegated && now - a.started >= 600)
            .collect();
        candidates.sort_by_key(|(_, a)| a.started);
        for (n, a) in candidates {
            let i = index(a.runner);
            if total < 3 && occupied[i] < [2, 1, 1][i] {
                long[n] = true;
                occupied[i] += 1;
                total += 1;
            }
        }
        long
    }
    pub fn permits(&self, jobs: &[Active], runner: RunnerId, delegated: bool, now: i64) -> bool {
        let i = index(runner);
        if !delegated {
            let direct = jobs.iter().filter(|a| !a.delegated);
            let all = direct.clone().count();
            return all < 16
                && (direct.filter(|a| a.runner == runner).count() < [6, 2, 4][i] || all < 12);
        }
        let seats = self.long_seats(jobs, now);
        let quick = jobs
            .iter()
            .enumerate()
            .filter(|(index, a)| a.delegated && !seats[*index]);
        quick.clone().count() < 5
            && quick.filter(|(_, a)| a.runner == runner).count() < [3, 2, 2][i]
    }
}
