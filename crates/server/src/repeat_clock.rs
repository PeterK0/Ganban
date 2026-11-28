//! The host's clock for repeating tasks (`ganban_core::repeat`): once at startup, catching up
//! on what was missed while the host was off, then every minute. A task that comes back pulses
//! the open clients (so their lists refetch) and leaves a note in the bell.

use ganban_core::{repeat, Db};

use crate::events::EventHub;

/// One pass on the host's calendar day. Returns how many tasks came back.
pub async fn tick(db: &Db, hub: &EventHub) -> usize {
    let run = match repeat::run_due(db, repeat::today()).await {
        Ok(run) => run,
        Err(e) => {
            tracing::warn!("repeating tasks: check failed: {e}");
            return 0;
        }
    };
    for task in &run.returned {
        if let Err(e) = repeat::notify_returned(db, task).await {
            tracing::warn!("repeating tasks: no bell note for task {}: {e}", task.id);
        }
    }
    if run.moved > 0 {
        hub.publish("tasks");
    }
    run.returned.len()
}

/// Run [`tick`] now and then every minute until the daemon stops.
pub fn spawn(db: Db, hub: EventHub, mut stop: tokio::sync::watch::Receiver<bool>) {
    tokio::spawn(async move {
        loop {
            tick(&db, &hub).await;
            tokio::select! {
                _ = tokio::time::sleep(std::time::Duration::from_secs(60)) => {}
                _ = stop.changed() => return,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    use crate::commands::testkit::{owner, seed, test_db};

    /// A Done task whose day has come is To Do after a tick; open clients hear "tasks".
    #[tokio::test]
    async fn a_tick_brings_a_done_task_back_and_pulses() {
        let db = test_db("repeat_clock").await;
        let me = owner(&db).await;
        let project = seed(&db, "create_project", json!({ "input": { "name": "Home" } })).await["id"].as_i64().unwrap();
        let input = json!({ "input": { "project_id": project, "title": "Shopping list", "status": "Done", "priority": "Low" } });
        let task = seed(&db, "create_task", input).await["id"].as_i64().unwrap();
        let yesterday = (repeat::today() - chrono::Duration::days(1)).format("%Y-%m-%d").to_string();
        sqlx::query("UPDATE tasks SET repeat_every = 1, repeat_unit = 'weeks', repeat_next = ?1, repeat_anchor = ?1 WHERE id = ?2")
            .bind(&yesterday)
            .bind(task)
            .execute(&db)
            .await
            .unwrap();
        let hub = EventHub::new();
        let mut pulses = hub.subscribe();
        assert_eq!(tick(&db, &hub).await, 1);
        assert_eq!(pulses.try_recv().unwrap().1, "tasks");
        let status: String =
            sqlx::query_scalar("SELECT status FROM tasks WHERE id = ?").bind(task).fetch_one(&db).await.unwrap();
        assert_eq!(status, "To Do");
        let bell: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE user_id = ? AND link_task_id = ?")
            .bind(me.id)
            .bind(task)
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(bell, 1);
        // Nothing due: no pulse.
        assert_eq!(tick(&db, &hub).await, 0);
        assert!(pulses.try_recv().is_err());
    }
}
