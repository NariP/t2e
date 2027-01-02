use super::vault::Account;
use std::{
    collections::HashMap,
    sync::{Mutex, MutexGuard},
};

const LIFETIME_MS: i64 = 120_000;
const LIMIT: usize = 100;

struct Held<T> {
    org: String,
    account: String,
    identity: String,
    scope: String,
    expires: i64,
    item: T,
}

impl<T> Held<T> {
    fn binds(&self, a: &Account, org: &str, now: i64) -> bool {
        self.org == org
            && self.account == a.id
            && self.identity == a.identity
            && self.scope == a.scope
            && self.expires > now
    }
}

pub(super) struct Tickets<T> {
    open: Mutex<HashMap<String, Held<T>>>,
    serial: Mutex<()>,
}

impl<T> Default for Tickets<T> {
    fn default() -> Self {
        Self {
            open: Mutex::new(HashMap::new()),
            serial: Mutex::new(()),
        }
    }
}

impl<T> Tickets<T> {
    pub(super) fn hold(
        &self,
        a: &Account,
        org: &str,
        item: T,
        now: i64,
    ) -> Result<(String, i64), String> {
        let language = a.language;
        let mut open = self.open.lock().map_err(|_| {
            language.text(
                "The confirmation state could not be accessed.",
                "확인창 상태 오류",
            )
        })?;
        open.retain(|_, t| t.expires > now);
        if open.len() >= LIMIT {
            return Err(language
                .text(
                    "Too many confirmation requests are open.",
                    "열린 확인 요청이 너무 많아요.",
                )
                .into());
        }
        let ticket = uuid::Uuid::new_v4().to_string();
        let expires = now + LIFETIME_MS;
        open.insert(
            ticket.clone(),
            Held {
                org: org.into(),
                account: a.id.clone(),
                identity: a.identity.clone(),
                scope: a.scope.clone(),
                expires,
                item,
            },
        );
        Ok((ticket, expires))
    }

    pub(super) fn take(
        &self,
        a: &Account,
        org: &str,
        ticket: &str,
        now: i64,
    ) -> Result<(T, MutexGuard<'_, ()>), String> {
        let language = a.language;
        let held = self
            .open
            .lock()
            .map_err(|_| {
                language.text(
                    "The confirmation state could not be accessed.",
                    "확인창 상태 오류",
                )
            })?
            .remove(ticket)
            .ok_or(language.text(
                "Reopen the confirmation because it was already used or has expired.",
                "이미 사용했거나 만료된 확인창이에요. 다시 열어 주세요.",
            ))?;
        if !held.binds(a, org, now) {
            return Err(language
                .text(
                    "The account or permissions changed or the confirmation expired.",
                    "계정·권한 범위가 바뀌었거나 확인 시간이 지났어요.",
                )
                .into());
        }
        let serial = self.serial.lock().map_err(|_| {
            language.text(
                "The execution lock could not be acquired.",
                "실행 잠금 오류",
            )
        })?;
        Ok((held.item, serial))
    }

    #[cfg(test)]
    pub(super) fn expire(&self, ticket: &str) {
        if let Some(held) = self.open.lock().unwrap().get_mut(ticket) {
            held.expires = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HELD_AT: i64 = 1_781_492_400_000;

    fn account() -> Account {
        serde_json::from_value(serde_json::json!({
            "id": "a1", "org": "hobby", "service": "gcp", "kind": "cli", "label": "Work",
            "identity": "me@example.com", "scope": "project", "archived": false, "hasSecret": false
        }))
        .unwrap()
    }

    #[test]
    fn tickets_are_single_use_and_bound_to_the_account() {
        let store = Tickets::default();
        let a = account();
        let (ticket, expires) = store.hold(&a, "hobby", 7, HELD_AT).unwrap();
        assert_eq!(expires, HELD_AT + LIFETIME_MS);
        let last_valid_instant = expires - 1;
        assert_eq!(
            store
                .take(&a, "hobby", &ticket, last_valid_instant)
                .map(|(v, _)| v),
            Ok(7)
        );
        assert!(store.take(&a, "hobby", &ticket, HELD_AT).is_err());
        for change in 0..5 {
            let (ticket, expires) = store.hold(&a, "hobby", 1, HELD_AT).unwrap();
            let mut other = a.clone();
            let mut org = "hobby";
            let mut taken_at = HELD_AT;
            match change {
                0 => org = "acme",
                1 => other.identity = "you@example.com".into(),
                2 => other.scope = "other".into(),
                3 => taken_at = expires,
                _ => store.expire(&ticket),
            }
            assert!(store.take(&other, org, &ticket, taken_at).is_err());
        }
    }

    #[test]
    fn at_most_one_hundred_tickets_stay_open() {
        let store = Tickets::default();
        let a = account();
        for _ in 0..LIMIT {
            store.hold(&a, "hobby", (), HELD_AT).unwrap();
        }
        let last_valid_instant = HELD_AT + LIFETIME_MS - 1;
        assert!(store.hold(&a, "hobby", (), last_valid_instant).is_err());
        store
            .hold(&a, "hobby", (), HELD_AT + LIFETIME_MS)
            .expect("expired tickets free their places");
    }
}
