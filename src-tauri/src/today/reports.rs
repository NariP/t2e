use super::*;
use chrono::{Days, Duration, Local, NaiveTime, TimeZone};
pub(super) fn set_report(
    db: &Connection,
    org: &str,
    bot: &str,
    hm: &str,
    enabled: bool,
    language: &str,
) -> Result<()> {
    let time = NaiveTime::parse_from_str(hm, "%H:%M").map_err(|_| "Choose a valid local time.")?;
    if !matches!(language, "en" | "ko") {
        return Err("Choose a supported report language.".into());
    }
    let n=db.execute("INSERT INTO bot_report(bot,hm,enabled,language) SELECT id,?,?,? FROM spaces WHERE id=? AND org=? AND kind='bot' ON CONFLICT(bot) DO UPDATE SET hm=excluded.hm,enabled=excluded.enabled,language=excluded.language",params![time.format("%H:%M").to_string(),enabled,language,bot,org]).map_err(err)?;
    if n != 1 {
        return Err("Choose a bot in this organization.".into());
    }
    Ok(())
}
pub(super) fn stamp(day: chrono::NaiveDate, hm: NaiveTime) -> Result<i64> {
    let base = day.and_time(hm);
    (0..=180)
        .find_map(|m| {
            Local
                .from_local_datetime(&(base + Duration::minutes(m)))
                .earliest()
        })
        .map(|v| v.timestamp())
        .ok_or("Report time is unavailable in this timezone.".into())
}
pub(crate) fn report_tick(db: &mut Connection, at: i64) -> Result<Option<i64>> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let today = Local
        .timestamp_opt(at, 0)
        .single()
        .ok_or("Invalid clock.")?
        .date_naive();
    let date = today.to_string();
    let tomorrow = today
        .checked_add_days(Days::new(1))
        .ok_or("Invalid report day.")?;
    let midnight = stamp(today, NaiveTime::MIN)?;
    let mut config=tx.prepare("SELECT r.bot,s.name,s.org,r.hm,r.language,r.last_day FROM bot_report r JOIN spaces s ON s.id=r.bot WHERE r.enabled=1 AND s.connected=1").map_err(err)?;
    let bots = config
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(5)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(config);
    let mut next = None;
    for (bot, name, org, hm, language, last) in bots {
        let time = NaiveTime::parse_from_str(&hm, "%H:%M").map_err(err)?;
        let due = stamp(today, time)?;
        if due <= at && last.as_deref() != Some(&date) {
            let mut query=tx.prepare("SELECT a.prompt,a.state FROM tasks a JOIN threads t ON t.id=a.parent WHERE t.space=?1 AND (a.state='ready' OR a.finished BETWEEN ?2 AND ?3) ORDER BY coalesce(a.finished,?3) DESC LIMIT 20").map_err(err)?;
            let work = query
                .query_map(params![bot, midnight, at], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(err)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(err)?;
            drop(query);
            if !work.is_empty() {
                let ko = language == "ko";
                let line = |state: &str| {
                    let input = work
                        .iter()
                        .filter(|(_, s)| match state {
                            "done" => s == "done",
                            "stuck" => s != "done" && s != "ready",
                            _ => s == "ready",
                        })
                        .take(5)
                        .map(|(title, _)| {
                            title
                                .split_whitespace()
                                .collect::<Vec<_>>()
                                .join(" ")
                                .chars()
                                .take(160)
                                .collect::<String>()
                        })
                        .collect::<Vec<_>>()
                        .join(", ");
                    if input.is_empty() {
                        if ko { "없음" } else { "None" }.to_owned()
                    } else {
                        input
                    }
                };
                let report = if ko {
                    format!(
                        "{name} · 오늘 한 일 — {}\n막힌 일 — {}\n이어 할 일 — {}",
                        line("done"),
                        line("stuck"),
                        line("next")
                    )
                } else {
                    format!(
                        "{name} · Completed — {}\nBlocked — {}\nNext — {}",
                        line("done"),
                        line("stuck"),
                        line("next")
                    )
                };
                let space = format!("today:{org}");
                tx.execute(
                    "INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES(?,'today','Today',?)",
                    params![space, org],
                )
                .map_err(err)?;
                let existing:Option<String>=tx.query_row("SELECT id FROM threads WHERE space=? AND archived=0 ORDER BY rowid DESC LIMIT 1",[&space],|r|r.get(0)).optional().map_err(err)?;
                let thread = match existing {
                    Some(v) => v,
                    None => tx
                        .query_row(
                            "INSERT INTO threads(space,title) VALUES(?,?) RETURNING id",
                            params![
                                space,
                                if ko {
                                    "봇 일일 보고"
                                } else {
                                    "Daily bot reports"
                                }
                            ],
                            |r| r.get(0),
                        )
                        .map_err(err)?,
                };
                if tx
                    .execute(
                        "INSERT OR IGNORE INTO bot_daily_received VALUES(?,?,?)",
                        params![bot, date, thread],
                    )
                    .map_err(err)?
                    == 1
                {
                    tx.execute(
                        "INSERT INTO messages(thread,role,body) VALUES(?,'assistant',?)",
                        params![thread, report],
                    )
                    .map_err(err)?;
                }
            }
            tx.execute(
                "UPDATE bot_report SET last_day=? WHERE bot=?",
                params![date, bot],
            )
            .map_err(err)?;
        }
        let next_at = if due > at {
            due
        } else {
            stamp(tomorrow, time)?
        };
        next = Some(next.map_or(next_at, |n: i64| n.min(next_at)));
    }
    tx.commit().map_err(err)?;
    Ok(next)
}
