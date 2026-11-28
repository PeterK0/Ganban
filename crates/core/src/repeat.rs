//! Repeating tasks (GLOSSARY: Repeating task). A task may carry one rule, "every N days,
//! weeks, months or years", and the day it next comes back. On that day, a calendar date in
//! the host's local time, the host looks at the task: a Done task becomes To Do again (and
//! no longer counts as completed); any other status is left alone. Either way the day moves
//! on by the interval until it is in the future. It is the same task every time.
//!
//! The days keep a fixed rhythm counted from the rule's anchor (the day the rule was set
//! to), not "N days after it was ticked": monthly from the 31st comes back on the last day
//! of a shorter month and on the 31st again after. A host that was off catches up with one
//! return, not one per missed interval. Archived tasks, and the tasks of archived projects,
//! don't come back.
//!
//! The rule lives in four nullable columns on `tasks` (`repeat_every`, `repeat_unit`,
//! `repeat_next`, `repeat_anchor`), so the replica's row sync carries it like any field.

use chrono::{Datelike, Months, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;

use crate::db::Db;
use crate::domain_events::{emit, DomainEvent};
use crate::error::{AppError, Result};
use crate::models::Task;

/// The units a rule counts in.
pub const UNITS: &[&str] = &["days", "weeks", "months", "years"];
/// The largest N in "every N …".
pub const MAX_EVERY: i64 = 999;

/// A rule as the create and update commands take it: `{"every": 2, "unit": "weeks",
/// "next": "2026-12-05"}`. `null` in an update clears the rule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepeatRule {
    pub every: i64,
    pub unit: String,
    /// The day it next comes back, `YYYY-MM-DD` (the host's calendar).
    pub next: String,
}

impl RepeatRule {
    /// The rule's next day, once the rule is known to be sound: N from 1 to 999, a known
    /// unit, a real date.
    pub fn validate(&self) -> Result<NaiveDate> {
        if !(1..=MAX_EVERY).contains(&self.every) {
            return Err(AppError::InvalidInput(format!(
                "a task repeats every 1 to {MAX_EVERY} days, weeks, months or years"
            )));
        }
        if !UNITS.contains(&self.unit.as_str()) {
            return Err(AppError::InvalidInput(format!("unknown repeat unit '{}'", self.unit)));
        }
        NaiveDate::parse_from_str(&self.next, "%Y-%m-%d")
            .map_err(|_| AppError::InvalidInput(format!("'{}' is not a date (YYYY-MM-DD)", self.next)))
    }
}

/// Today on the host's calendar: the day rules are counted in.
pub fn today() -> NaiveDate {
    chrono::Local::now().date_naive()
}

/// The `k`th day of the rhythm that starts on `anchor`: `anchor` itself for `k = 0`. A month
/// without the anchor's day uses its last day. `None` past the calendar's end.
pub fn occurrence(anchor: NaiveDate, every: i64, unit: &str, k: i64) -> Option<NaiveDate> {
    let steps = every.checked_mul(k)?;
    match unit {
        "days" => anchor.checked_add_signed(chrono::Duration::try_days(steps)?),
        "weeks" => anchor.checked_add_signed(chrono::Duration::try_weeks(steps)?),
        "months" => anchor.checked_add_months(Months::new(u32::try_from(steps).ok()?)),
        "years" => anchor.checked_add_months(Months::new(u32::try_from(steps.checked_mul(12)?).ok()?)),
        _ => None,
    }
}

/// The first day of the rhythm from `anchor` that is after `today`.
pub fn next_after(anchor: NaiveDate, every: i64, unit: &str, today: NaiveDate) -> Option<NaiveDate> {
    if anchor > today {
        return Some(anchor);
    }
    // A first guess at the number of steps already gone, then walk the few left.
    let mut k = match unit {
        "days" => (today - anchor).num_days() / every,
        "weeks" => (today - anchor).num_days() / (7 * every),
        "months" | "years" => {
            let months = (today.year() - anchor.year()) as i64 * 12 + today.month() as i64 - anchor.month() as i64;
            months / if unit == "years" { 12 * every } else { every }
        }
        _ => return None,
    }
    .max(0);
    loop {
        let day = occurrence(anchor, every, unit, k)?;
        if day > today {
            return Some(day);
        }
        k += 1;
    }
}

/// What a task's day does to it by `today`: `None` while its day is still ahead (or it has no
/// usable rule), else whether it comes back (it was Done) and its next day.
pub fn due(task: &Task, today: NaiveDate) -> Option<(bool, NaiveDate)> {
    let (every, unit, next) = (task.repeat_every?, task.repeat_unit.as_deref()?, task.repeat_next?);
    if next > today || !(1..=MAX_EVERY).contains(&every) {
        return None;
    }
    // An anchor after the next day (a sync merge that took one side's anchor and the other's
    // day) can't be the rhythm's start: the next day starts it again.
    let anchor = task.repeat_anchor.filter(|a| *a <= next).unwrap_or(next);
    Some((task.status == "Done", next_after(anchor, every, unit, today)?))
}

async fn task_in(conn: &mut SqliteConnection, task_id: i64) -> Result<Task> {
    Ok(sqlx::query_as::<_, Task>("SELECT * FROM tasks WHERE id = ?").bind(task_id).fetch_one(conn).await?)
}

/// Settle one task's day by `today`, in the caller's write transaction. Returns the task as
/// it is now, and whether it came back.
async fn settle(conn: &mut SqliteConnection, task: Task, today: NaiveDate) -> Result<(Task, bool)> {
    let project_archived: bool = sqlx::query_scalar("SELECT archived FROM projects WHERE id = ?")
        .bind(task.project_id)
        .fetch_optional(&mut *conn)
        .await?
        .unwrap_or(false);
    if task.archived || project_archived {
        return Ok((task, false));
    }
    let Some((back, next)) = due(&task, today) else { return Ok((task, false)) };
    sqlx::query(
        "UPDATE tasks SET repeat_next = ?, updated_at = ?, \
           status = CASE WHEN ? THEN 'To Do' ELSE status END, \
           completed_at = CASE WHEN ? THEN NULL ELSE completed_at END \
         WHERE id = ?",
    )
    .bind(next)
    .bind(Utc::now())
    .bind(back)
    .bind(back)
    .bind(task.id)
    .execute(&mut *conn)
    .await?;
    Ok((task_in(conn, task.id).await?, back))
}

/// Write a rule change (`Some(rule)` sets, `None` clears) onto `current`, in the caller's
/// write transaction, and handle at once a rule whose day has already come. The same rule
/// sent again (an editor saving its other fields) changes nothing, so the rhythm keeps its
/// anchor. Returns the task as it is now; the caller tells of a status change once committed.
pub async fn write_rule(
    conn: &mut SqliteConnection,
    current: Task,
    rule: Option<&RepeatRule>,
    today: NaiveDate,
) -> Result<Task> {
    let Some(rule) = rule else {
        sqlx::query(
            "UPDATE tasks SET repeat_every = NULL, repeat_unit = NULL, repeat_next = NULL, repeat_anchor = NULL, \
             updated_at = ? WHERE id = ?",
        )
        .bind(Utc::now())
        .bind(current.id)
        .execute(&mut *conn)
        .await?;
        return task_in(conn, current.id).await;
    };
    let next = rule.validate()?;
    let same = current.repeat_every == Some(rule.every)
        && current.repeat_unit.as_deref() == Some(rule.unit.as_str())
        && current.repeat_next == Some(next);
    if same {
        return Ok(current);
    }
    sqlx::query(
        "UPDATE tasks SET repeat_every = ?, repeat_unit = ?, repeat_next = ?, repeat_anchor = ?, updated_at = ? \
         WHERE id = ?",
    )
    .bind(rule.every)
    .bind(&rule.unit)
    .bind(next)
    .bind(next)
    .bind(Utc::now())
    .bind(current.id)
    .execute(&mut *conn)
    .await?;
    let task = task_in(conn, current.id).await?;
    Ok(settle(conn, task, today).await?.0)
}

/// Set or clear a task's rule on its own (the create command, after the task exists).
pub async fn set_rule(db: &Db, task_id: i64, rule: Option<&RepeatRule>) -> Result<Task> {
    let mut tx = crate::db::begin_write(db).await?;
    let current = task_in(&mut tx, task_id).await?;
    let prev_status = current.status.clone();
    let task = write_rule(&mut tx, current, rule, today()).await?;
    tx.commit().await?;
    if task.status != prev_status {
        status_changed(&task, &prev_status);
    }
    Ok(task)
}

fn status_changed(task: &Task, prev_status: &str) {
    emit(DomainEvent {
        kind: "task.status_changed".into(),
        project_id: Some(task.project_id),
        entity_id: task.id,
        data: serde_json::json!({ "status": task.status, "prev_status": prev_status, "priority": task.priority }),
    });
}

/// What one pass of the host's clock did.
#[derive(Debug, Default)]
pub struct DueRun {
    /// The tasks that came back (were Done, are To Do now).
    pub returned: Vec<Task>,
    /// Tasks whose day moved on, those that came back included.
    pub moved: usize,
}

/// Every task whose day has come by `today`: a Done one comes back, and each one's day moves
/// on. Archived tasks and the tasks of archived projects wait. One short transaction per task,
/// so a long list never holds the write lock.
pub async fn run_due(db: &Db, today: NaiveDate) -> Result<DueRun> {
    let ids: Vec<i64> = sqlx::query_scalar(
        "SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id \
         WHERE t.repeat_next IS NOT NULL AND t.repeat_next <= ? AND t.archived = 0 AND p.archived = 0 \
         ORDER BY t.id",
    )
    .bind(today)
    .fetch_all(db)
    .await?;
    let mut run = DueRun::default();
    for id in ids {
        let mut tx = crate::db::begin_write(db).await?;
        let task = task_in(&mut tx, id).await?;
        let (prev_status, before) = (task.status.clone(), task.repeat_next);
        let (task, back) = settle(&mut tx, task, today).await?;
        tx.commit().await?;
        if task.repeat_next != before {
            run.moved += 1;
        }
        if back {
            status_changed(&task, &prev_status);
            run.returned.push(task);
        }
    }
    Ok(run)
}

/// "every day", "every 2 weeks".
pub fn every_label(every: i64, unit: &str) -> String {
    if every == 1 {
        format!("every {}", unit.trim_end_matches('s'))
    } else {
        format!("every {every} {unit}")
    }
}

/// Tell the bell that `task` came back: its assignees who can see it, or, with none, the
/// host's owner (who sees every task).
pub async fn notify_returned(db: &Db, task: &Task) -> Result<()> {
    let audience = crate::visibility::audience(db, task.id).await?;
    let assignees: Vec<i64> =
        sqlx::query_scalar("SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY user_id")
            .bind(task.id)
            .fetch_all(db)
            .await?;
    let mut to: Vec<i64> = assignees.into_iter().filter(|u| audience.contains(u)).collect();
    if to.is_empty() {
        to = sqlx::query_scalar("SELECT id FROM users WHERE is_owner = 1").fetch_all(db).await?;
    }
    let title = format!("{} is back on your list", task.title);
    let body =
        task.repeat_unit.as_deref().zip(task.repeat_every).map(|(u, n)| format!("It repeats {}.", every_label(n, u)));
    for user in to {
        crate::ops::create_notification(db, user, "task", &title, body.as_deref(), Some(task.id)).await?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "repeat_tests.rs"]
mod tests;
