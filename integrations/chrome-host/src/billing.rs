use super::*;
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Amount {
    pub service: String,
    pub value: String,
    pub unit: String,
}
impl Amount {
    pub fn check(&self) -> Result<()> {
        let digits = self.value.strip_prefix('-').unwrap_or(&self.value);
        let (whole, dec) = digits
            .split_once('.')
            .map_or((digits, None), |(w, d)| (w, Some(d)));
        if self.service.trim().is_empty()
            || self.service.chars().count() > 40
            || self.service.chars().any(char::is_control)
            || !matches!(self.unit.as_str(), "USD" | "EUR" | "KRW")
            || whole.is_empty()
            || whole.len() > 9
            || !whole.bytes().all(|b| b.is_ascii_digit())
            || dec.is_some_and(|d| {
                d.is_empty() || d.len() > 6 || !d.bytes().all(|b| b.is_ascii_digit())
            })
        {
            return Err("Select one supported currency amount.".into());
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
pub(super) struct Grant {
    until: u64,
    receipt: Option<Amount>,
}
fn selected<'a>(state: &'a mut State, org: &str, profile: &str) -> Result<&'a mut Profile> {
    state
        .profiles
        .iter_mut()
        .find(|p| p.organization == org && p.profile == profile && !p.paused)
        .ok_or("Choose a paired active Chrome profile.".into())
}
pub fn arm(root: &Path, org: &str, profile: &str, now: u64) -> Result<()> {
    with_state(root, |s| {
        selected(s, org, profile)?.billing = Some(Grant {
            until: now.saturating_add(120),
            receipt: None,
        });
        Ok(((), true))
    })
}
pub(super) fn submit(profile: &mut Profile, raw: &Value, now: u64) -> Result<(Value, bool)> {
    let grant = profile
        .billing
        .as_mut()
        .filter(|g| g.until > now && g.receipt.is_none() && !profile.paused)
        .ok_or("Start a new billing selection in the installed desktop add-on first.")?;
    let amount: Amount = serde_json::from_value(raw.clone()).map_err(message)?;
    amount.check()?;
    grant.receipt = Some(amount);
    Ok((json!({"ok":true}), true))
}
pub fn take(root: &Path, org: &str, profile: &str, now: u64) -> Result<Option<Amount>> {
    with_state(root, |s| {
        let p = selected(s, org, profile)?;
        if p.billing.as_ref().is_some_and(|g| g.until <= now) {
            p.billing = None;
            return Ok((None, true));
        }
        let value = p.billing.as_mut().and_then(|g| g.receipt.take());
        let changed = value.is_some();
        if changed {
            p.billing = None
        }
        Ok((value, changed))
    })
}
