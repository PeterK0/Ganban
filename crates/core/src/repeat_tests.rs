use super::*;
use crate::models::{CreateProjectInput, CreateTaskInput, UpdateTaskInput};
use crate::ops;

fn d(s: &str) -> NaiveDate {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
}

fn rule(every: i64, unit: &str, next: &str) -> RepeatRule {
    RepeatRule { every, unit: unit.into(), next: next.into() }
}

// ----- The date arithmetic -----

#[test]
fn monthly_on_the_31st_keeps_to_the_31st_through_short_months() {
    let a = d("2026-01-31");
    let days: Vec<_> = (0..5).map(|k| occurrence(a, 1, "months", k).unwrap()).collect();
    assert_eq!(days, [d("2026-01-31"), d("2026-02-28"), d("2026-03-31"), d("2026-04-30"), d("2026-05-31")]);
    // Counted from the anchor, a short month doesn't pull the later days back.
    assert_eq!(next_after(a, 1, "months", d("2026-02-28")), Some(d("2026-03-31")));
    assert_eq!(next_after(a, 1, "months", d("2026-04-15")), Some(d("2026-04-30")));
}

#[test]
fn leap_days_and_years() {
    let a = d("2024-02-29");
    assert_eq!(occurrence(a, 1, "years", 1), Some(d("2025-02-28")));
    assert_eq!(occurrence(a, 1, "years", 4), Some(d("2028-02-29")));
    assert_eq!(next_after(a, 1, "years", d("2027-03-01")), Some(d("2028-02-29")));
    // Daily across the leap day.
    assert_eq!(next_after(d("2028-02-27"), 1, "days", d("2028-02-28")), Some(d("2028-02-29")));
    // Monthly from the 30th: February is short, leap or not.
    assert_eq!(occurrence(d("2028-01-30"), 1, "months", 1), Some(d("2028-02-29")));
    assert_eq!(occurrence(d("2027-01-30"), 1, "months", 1), Some(d("2027-02-28")));
}

#[test]
fn the_next_day_is_on_the_rhythm_and_after_today() {
    // Every second Saturday, from Sat 5 Dec 2026.
    let a = d("2026-12-05");
    assert_eq!(next_after(a, 2, "weeks", d("2026-12-05")), Some(d("2026-12-19")));
    assert_eq!(next_after(a, 2, "weeks", d("2026-12-18")), Some(d("2026-12-19")));
    assert_eq!(next_after(a, 2, "weeks", d("2026-12-19")), Some(d("2027-01-02")));
    // Not yet started: the anchor itself.
    assert_eq!(next_after(a, 2, "weeks", d("2026-12-01")), Some(a));
    // Every 3 days, every 2 years.
    assert_eq!(next_after(d("2026-01-01"), 3, "days", d("2026-01-07")), Some(d("2026-01-10")));
    assert_eq!(next_after(d("2026-06-15"), 2, "years", d("2026-06-15")), Some(d("2028-06-15")));
}

#[test]
fn catching_up_after_many_missed_intervals_lands_in_the_future() {
    // A host that was off for years: one jump, onto the rhythm.
    assert_eq!(next_after(d("2020-01-01"), 1, "days", d("2026-11-25")), Some(d("2026-11-26")));
    assert_eq!(next_after(d("2020-01-04"), 1, "weeks", d("2026-11-25")), Some(d("2026-11-28")));
    assert_eq!(next_after(d("2019-08-31"), 1, "months", d("2026-11-25")), Some(d("2026-11-30")));
    assert_eq!(next_after(d("2019-08-31"), 1, "months", d("2026-11-30")), Some(d("2026-12-31")));
    assert_eq!(next_after(d("2001-03-10"), 999, "days", d("2026-11-25")).map(|n| n > d("2026-11-25")), Some(true));
    assert_eq!(next_after(d("2000-01-01"), 999, "years", d("2026-11-25")), Some(d("2999-01-01")));
}

#[test]
fn a_rule_is_checked() {
    assert_eq!(rule(2, "weeks", "2026-12-05").validate().unwrap(), d("2026-12-05"));
    assert_eq!(rule(999, "years", "2026-12-05").validate().unwrap(), d("2026-12-05"));
    for bad in [
        rule(0, "days", "2026-12-05"),
        rule(1000, "days", "2026-12-05"),
        rule(-1, "days", "2026-12-05"),
        rule(1, "fortnights", "2026-12-05"),
        rule(1, "days", "2026-02-30"),
        rule(1, "days", "5 Dec"),
        rule(1, "days", ""),
    ] {
        assert!(bad.validate().unwrap_err().is_invalid_input(), "{bad:?}");
    }
    assert_eq!(every_label(1, "weeks"), "every week");
    assert_eq!(every_label(3, "months"), "every 3 months");
}

// ----- On the database -----

async fn test_db(tag: &str) -> Db {
    let path = std::env::temp_dir().join(format!("ganban_repeat_{}_{}.db", std::process::id(), tag));
    for ext in ["db", "db-wal", "db-shm"] {
        let _ = std::fs::remove_file(path.with_extension(ext));
    }
    crate::init_db(&path).await.unwrap()
}

async fn project(db: &Db) -> i64 {
    ops::create_project(db, CreateProjectInput { name: "Home".into(), description: None }).await.unwrap().id
}

async fn task(db: &Db, project: i64, title: &str, status: &str) -> Task {
    let input = CreateTaskInput {
        project_id: project,
        area_id: None,
        title: title.into(),
        description: None,
        status: status.into(),
        priority: "Low".into(),
        prefix: None,
        cost: None,
        currency: None,
        deadline: None,
    };
    ops::create_task(db, input).await.unwrap()
}

/// Give `task` a rule straight in the table (so its day can be in the past without being
/// handled at once).
async fn rule_in_table(db: &Db, task: i64, every: i64, unit: &str, next: &str) {
    sqlx::query("UPDATE tasks SET repeat_every = ?, repeat_unit = ?, repeat_next = ?, repeat_anchor = ? WHERE id = ?")
        .bind(every)
        .bind(unit)
        .bind(next)
        .bind(next)
        .bind(task)
        .execute(db)
        .await
        .unwrap();
}

async fn reread(db: &Db, id: i64) -> Task {
    sqlx::query_as::<_, Task>("SELECT * FROM tasks WHERE id = ?").bind(id).fetch_one(db).await.unwrap()
}

#[tokio::test]
async fn on_its_day_a_done_task_comes_back_and_others_only_move_on() {
    let db = test_db("job").await;
    let p = project(&db).await;
    let shopping = task(&db, p, "Shopping list", "Done").await;
    let busy = task(&db, p, "Clean", "In Progress").await;
    let later = task(&db, p, "Later", "Done").await;
    let filed = task(&db, p, "Filed", "Done").await;
    ops::update_task_status(&db, shopping.id, "Done".into()).await.unwrap();
    rule_in_table(&db, shopping.id, 1, "weeks", "2026-11-21").await;
    rule_in_table(&db, busy.id, 1, "weeks", "2026-11-21").await;
    rule_in_table(&db, later.id, 1, "weeks", "2026-11-28").await;
    rule_in_table(&db, filed.id, 1, "weeks", "2026-11-21").await;
    ops::archive_task(&db, filed.id, true).await.unwrap();

    let run = run_due(&db, d("2026-11-21")).await.unwrap();
    assert_eq!(run.returned.iter().map(|t| t.id).collect::<Vec<_>>(), [shopping.id]);
    assert_eq!(run.moved, 2);

    let s = reread(&db, shopping.id).await;
    assert_eq!((s.status.as_str(), s.completed_at, s.repeat_next), ("To Do", None, Some(d("2026-11-28"))));
    assert_eq!(s.repeat_anchor, Some(d("2026-11-21")), "the rhythm keeps its anchor");
    let b = reread(&db, busy.id).await;
    assert_eq!((b.status.as_str(), b.repeat_next), ("In Progress", Some(d("2026-11-28"))));
    let l = reread(&db, later.id).await;
    assert_eq!((l.status.as_str(), l.repeat_next), ("Done", Some(d("2026-11-28"))), "its day hasn't come");
    let f = reread(&db, filed.id).await;
    assert_eq!((f.status.as_str(), f.repeat_next), ("Done", Some(d("2026-11-21"))), "archived: skipped");

    // Run again the same day: nothing more to do.
    let again = run_due(&db, d("2026-11-21")).await.unwrap();
    assert_eq!((again.returned.len(), again.moved), (0, 0));
}

#[tokio::test]
async fn a_long_gap_is_one_return_and_an_archived_project_waits() {
    let db = test_db("gap").await;
    let p = project(&db).await;
    let t = task(&db, p, "Monthly", "Done").await;
    rule_in_table(&db, t.id, 1, "months", "2025-01-31").await;
    let run = run_due(&db, d("2026-11-25")).await.unwrap();
    assert_eq!(run.returned.len(), 1, "one return, not one per missed month");
    assert_eq!(reread(&db, t.id).await.repeat_next, Some(d("2026-11-30")));

    let q = project(&db).await;
    let u = task(&db, q, "Shelved", "Done").await;
    rule_in_table(&db, u.id, 1, "days", "2026-11-01").await;
    ops::archive_project(&db, q, true).await.unwrap();
    assert_eq!(run_due(&db, d("2026-11-25")).await.unwrap().moved, 0);
    assert_eq!(reread(&db, u.id).await.status, "Done");
    // Setting a rule whose day has come waits there too.
    let set = UpdateTaskInput { repeat: Some(Some(rule(1, "days", "2026-01-01"))), ..Default::default() };
    let saved = ops::update_task(&db, u.id, set).await.unwrap();
    assert_eq!((saved.status.as_str(), saved.repeat_next), ("Done", Some(d("2026-01-01"))));
}

#[tokio::test]
async fn setting_a_rule_whose_day_has_come_is_handled_at_once() {
    let db = test_db("set").await;
    let p = project(&db).await;
    let t = task(&db, p, "Shopping list", "Done").await;
    let today = today();
    let set = |next: NaiveDate| UpdateTaskInput {
        repeat: Some(Some(rule(2, "weeks", &next.format("%Y-%m-%d").to_string()))),
        ..Default::default()
    };
    let saved = ops::update_task(&db, t.id, set(today)).await.unwrap();
    assert_eq!(saved.status, "To Do", "back at once");
    assert_eq!(saved.repeat_next, Some(today + chrono::Duration::days(14)));
    assert_eq!(saved.repeat_anchor, Some(today));

    // A future day: it waits, and the rule reads back as set.
    let fut = today + chrono::Duration::days(3);
    ops::update_task_status(&db, t.id, "Done".into()).await.unwrap();
    let saved = ops::update_task(&db, t.id, set(fut)).await.unwrap();
    assert_eq!(
        (saved.status.as_str(), saved.repeat_every, saved.repeat_unit.as_deref()),
        ("Done", Some(2), Some("weeks"))
    );
    assert_eq!((saved.repeat_next, saved.repeat_anchor), (Some(fut), Some(fut)));

    // The same rule sent again with another field keeps the anchor; a missing one keeps the rule.
    sqlx::query("UPDATE tasks SET repeat_anchor = '2026-01-31' WHERE id = ?").bind(t.id).execute(&db).await.unwrap();
    let saved = ops::update_task(&db, t.id, UpdateTaskInput { title: Some("Shop".into()), ..set(fut) }).await.unwrap();
    assert_eq!(saved.repeat_anchor, Some(d("2026-01-31")));
    let saved = ops::update_task(&db, t.id, UpdateTaskInput { title: Some("Shops".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(saved.repeat_every, Some(2));

    // A bad rule writes nothing, not even the other fields.
    let bad = UpdateTaskInput {
        title: Some("x".into()),
        repeat: Some(Some(rule(0, "weeks", "2026-12-01"))),
        ..Default::default()
    };
    assert!(ops::update_task(&db, t.id, bad).await.unwrap_err().is_invalid_input());
    assert_eq!(reread(&db, t.id).await.title, "Shops");

    // `null` clears it.
    let cleared =
        ops::update_task(&db, t.id, UpdateTaskInput { repeat: Some(None), ..Default::default() }).await.unwrap();
    assert_eq!(
        (cleared.repeat_every, cleared.repeat_unit, cleared.repeat_next, cleared.repeat_anchor),
        (None, None, None, None)
    );
}

#[tokio::test]
async fn the_bell_tells_the_assignees_who_see_it_or_else_the_owner() {
    let db = test_db("bell").await;
    let owner = crate::auth::ensure_owner(&db).await.unwrap();
    let p = project(&db).await;
    let t = task(&db, p, "Shopping list", "Done").await;
    rule_in_table(&db, t.id, 1, "weeks", "2026-11-21").await;
    let back = run_due(&db, d("2026-11-21")).await.unwrap().returned;
    notify_returned(&db, &back[0]).await.unwrap();
    let (user, title, body): (i64, String, Option<String>) =
        sqlx::query_as("SELECT user_id, title, body FROM notifications WHERE link_task_id = ?")
            .bind(t.id)
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(
        (user, title.as_str(), body.as_deref()),
        (owner, "Shopping list is back on your list", Some("It repeats every week."))
    );

    // Assigned to Mia, a member who sees it: she hears, not the owner.
    sqlx::query("INSERT INTO users (id, username, full_name) VALUES (7, 'mia', 'Mia')").execute(&db).await.unwrap();
    crate::auth::add_project_member(&db, p, 7, crate::auth::ROLE_MEMBER).await.unwrap();
    crate::assignments::assign(&db, t.id, 7, owner, None).await.unwrap();
    notify_returned(&db, &back[0]).await.unwrap();
    let to: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM notifications WHERE link_task_id = ? ORDER BY id")
        .bind(t.id)
        .fetch_all(&db)
        .await
        .unwrap();
    assert_eq!(to, [owner, 7]);
}
