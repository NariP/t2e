use crate::onboarding::RunnerId;

#[derive(Clone, Copy)]
pub(super) struct Active {
    pub runner: RunnerId,
    pub delegated: bool,
    pub started: i64,
}
#[derive(Default)]
pub(super) struct Policy {}
impl Policy {
    pub fn long_seats(&self, jobs: &[Active], now: i64) -> Vec<bool> {
        let mut long = vec![false; jobs.len()];
        let mut occupied = [0usize; RunnerId::ALL.len()];
        let mut total = 0;
        let mut candidates: Vec<_> = jobs
            .iter()
            .enumerate()
            .filter(|(_, a)| a.delegated && now - a.started >= 600)
            .collect();
        candidates.sort_by_key(|(_, a)| a.started);
        for (n, a) in candidates {
            let i = a.runner.index();
            if total < 3 && occupied[i] < a.runner.adapter().job_seats().long {
                long[n] = true;
                occupied[i] += 1;
                total += 1;
            }
        }
        long
    }
    pub fn permits(&self, jobs: &[Active], runner: RunnerId, delegated: bool, now: i64) -> bool {
        let seats = runner.adapter().job_seats();
        if !delegated {
            let direct = jobs.iter().filter(|a| !a.delegated);
            let all = direct.clone().count();
            return all < 16
                && (direct.filter(|a| a.runner == runner).count() < seats.direct || all < 12);
        }
        let long = self.long_seats(jobs, now);
        let quick = jobs
            .iter()
            .enumerate()
            .filter(|(index, a)| a.delegated && !long[*index]);
        quick.clone().count() < 5 && quick.filter(|(_, a)| a.runner == runner).count() < seats.quick
    }
}
