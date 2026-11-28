//! Repeating tasks over offline sync: the rule (four plain columns on `tasks`) survives a
//! round trip both ways, and a rule changed on both sides is a conflict like any field.

use ganban_core::models::{CreateProjectInput, CreateTaskInput, UpdateTaskInput};
use ganban_core::repeat::RepeatRule;
use ganban_core::{init_db_role, ops, sync, Db, Role};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;

fn temp_db(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("ganban_rtrep_{}_{}.db", std::process::id(), tag));
    for ext in ["db", "db-wal", "db-shm"] {
        let _ = std::fs::remove_file(p.with_extension(ext));
    }
    p
}

/// One sync_now run from the replica's perspective. Returns (ingest, push) reports.
async fn sync_run(host: &Db, replica: &Db, cursor: &mut String) -> (Value, Value) {
    // PULL
    let pulled = sync::pull(host, cursor).await.unwrap();
    let changes: Vec<sync::IncomingChange> = serde_json::from_value(pulled["changes"].clone()).unwrap();
    // INGEST
    let ingest = sync::ingest(replica, changes).await.unwrap();
    // persist cursor only after ingest
    *cursor = pulled["cursor"].as_str().unwrap().to_string();
    // COLLECT
    let pending = sync::local_pending(replica).await.unwrap();
    // PUSH
    let push = if pending.is_empty() {
        json!({ "applied": [], "conflicts": [], "rejected": [], "id_remap": {} })
    } else {
        let pchanges: Vec<sync::IncomingChange> = serde_json::from_value(Value::Array(pending.clone())).unwrap();
        sync::push(host, pchanges).await.unwrap()
    };
    // ACK confirmed
    let applied: HashSet<String> =
        push["applied"].as_array().unwrap().iter().filter_map(|v| v.as_str().map(String::from)).collect();
    let ack_items: Vec<Value> = pending
        .iter()
        .filter(|c| applied.contains(c["sync_uuid"].as_str().unwrap_or_default()))
        .map(|c| {
            json!({
                "entity": c["entity"], "sync_uuid": c["sync_uuid"],
                "op": c.get("op").cloned().unwrap_or_else(|| json!("upsert")),
                "pushed_updated_at": c["data"].get("updated_at").cloned().unwrap_or(Value::Null),
            })
        })
        .collect();
    sync::ack(replica, serde_json::from_value(Value::Array(ack_items)).unwrap()).await.unwrap();
    // record conflicts from both directions (what the orchestrator persists)
    let mut conflicts: Vec<Value> = ingest["conflicts"].as_array().cloned().unwrap_or_default();
    conflicts.extend(push["conflicts"].as_array().cloned().unwrap_or_default());
    if !conflicts.is_empty() {
        sync::record_conflicts(replica, conflicts).await.unwrap();
    }
    (ingest, push)
}

/// Stand up host + replica sharing the same task (replica bootstrapped by an
/// initial full-snapshot ingest), and return the task's sync_uuid + cursor.
async fn paired(tag: &str) -> (Db, Db, String, String) {
    let host = init_db_role(&temp_db(&format!("{tag}_host")), Role::Server).await.unwrap();
    let pid = ops::create_project(&host, CreateProjectInput { name: "P".into(), description: None }).await.unwrap().id;
    let tid = ops::create_task(
        &host,
        CreateTaskInput {
            project_id: pid,
            area_id: None,
            title: "T".into(),
            description: None,
            status: "To Do".into(),
            priority: "Medium".into(),
            prefix: None,
            cost: None,
            currency: None,
            deadline: None,
        },
    )
    .await
    .unwrap()
    .id;
    let t_uuid: String =
        sqlx::query_scalar("SELECT sync_uuid FROM tasks WHERE id=?").bind(tid).fetch_one(&host).await.unwrap();

    // Bootstrap the replica from a full snapshot.
    let replica = init_db_role(&temp_db(&format!("{tag}_replica")), Role::Replica).await.unwrap();
    let full = sync::pull(&host, "").await.unwrap();
    let changes: Vec<sync::IncomingChange> = serde_json::from_value(full["changes"].clone()).unwrap();
    sync::ingest(&replica, changes).await.unwrap();
    let cursor = full["cursor"].as_str().unwrap().to_string();
    (host, replica, t_uuid, cursor)
}

async fn rule_of(db: &Db, t_uuid: &str) -> (Option<i64>, Option<String>, Option<String>, Option<String>) {
    sqlx::query_as("SELECT repeat_every, repeat_unit, repeat_next, repeat_anchor FROM tasks WHERE sync_uuid=?")
        .bind(t_uuid)
        .fetch_one(db)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_rule_survives_a_round_trip_both_ways() {
    let (host, replica, t_uuid, mut cursor) = paired("both").await;
    let tid: i64 =
        sqlx::query_scalar("SELECT id FROM tasks WHERE sync_uuid=?").bind(&t_uuid).fetch_one(&host).await.unwrap();

    // Set on the host (a day far ahead, so it waits): the replica gets it.
    let rule = RepeatRule { every: 2, unit: "weeks".into(), next: "2099-12-05".into() };
    ops::update_task(&host, tid, UpdateTaskInput { repeat: Some(Some(rule)), ..Default::default() }).await.unwrap();
    sync_run(&host, &replica, &mut cursor).await;
    let want = (Some(2), Some("weeks".to_string()), Some("2099-12-05".to_string()), Some("2099-12-05".to_string()));
    assert_eq!(rule_of(&replica, &t_uuid).await, want, "pulled onto the replica");

    // Changed on the replica (offline): the host gets it.
    sqlx::query(
        "UPDATE tasks SET repeat_every=1, repeat_unit='months', repeat_next='2099-01-31', repeat_anchor='2099-01-31', \
         updated_at='2099-01-01T00:00:00.000000Z' WHERE sync_uuid=?",
    )
    .bind(&t_uuid)
    .execute(&replica)
    .await
    .unwrap();
    let (_, push) = sync_run(&host, &replica, &mut cursor).await;
    assert!(push["conflicts"].as_array().unwrap().is_empty(), "{push}");
    let want = (Some(1), Some("months".to_string()), Some("2099-01-31".to_string()), Some("2099-01-31".to_string()));
    assert_eq!(rule_of(&host, &t_uuid).await, want, "pushed onto the host");

    // Cleared on the host: cleared on the replica.
    ops::update_task(&host, tid, UpdateTaskInput { repeat: Some(None), ..Default::default() }).await.unwrap();
    sync_run(&host, &replica, &mut cursor).await;
    assert_eq!(rule_of(&replica, &t_uuid).await, (None, None, None, None));
}

#[tokio::test]
async fn a_rule_changed_in_two_places_is_a_conflict() {
    let (host, replica, t_uuid, mut cursor) = paired("clash").await;
    sqlx::query("UPDATE tasks SET repeat_every=1, repeat_unit='weeks', updated_at='2099-01-02T00:00:00.000000Z' WHERE sync_uuid=?")
        .bind(&t_uuid)
        .execute(&host)
        .await
        .unwrap();
    sqlx::query("UPDATE tasks SET repeat_every=3, repeat_unit='days', updated_at='2099-01-01T00:00:00.000000Z' WHERE sync_uuid=?")
        .bind(&t_uuid)
        .execute(&replica)
        .await
        .unwrap();
    let (ingest, _) = sync_run(&host, &replica, &mut cursor).await;
    assert_eq!(ingest["conflicts"].as_array().unwrap().len(), 1, "{ingest}");
    let c = &sync::get_conflicts(&replica).await.unwrap()[0];
    assert_eq!(c["clashing_cols"], json!(["repeat_every", "repeat_unit"]));
    assert_eq!(rule_of(&replica, &t_uuid).await.0, Some(3), "the local edit waits for the user");
}
