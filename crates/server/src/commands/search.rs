//! The search (`get_search_results`: the top bar's magnifier, the phone's More › Search): one query over task
//! names, descriptions, comments, events and projects, in groups. Any signed-in member may
//! search; what comes back is only what they may see (ADR 0002): their projects, the tasks
//! in their audience, comments shown under those tasks, and the events of their projects.

use ganban_core::search::{self, Scope};
use ganban_core::{auth, visibility};

use super::{command, reply, Access, Command};

/// Rows per group when the client doesn't say; and the most it may ask for.
const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;

pub(super) const COMMANDS: &[Command] = &[command("get_search_results").access(Access::AnyMember).run(|cx, a| {
    Box::pin(async move {
        let query = a.opt_str("query").unwrap_or_default();
        let limit = a.opt_i64("limit").map_or(DEFAULT_LIMIT, |l| (l.max(1) as usize).min(MAX_LIMIT));
        let scope = match cx.viewer() {
            None => Scope::default(),
            Some(v) => Scope {
                projects: Some(auth::accessible_project_ids(cx.db, v.user_id).await?.into_iter().collect()),
                tasks: visibility::visible_tasks(cx.db, v, None).await?,
                events: Some(auth::accessible_event_ids(cx.db, v.user_id).await?.into_iter().collect()),
            },
        };
        reply(search::search(cx.db, &query, &scope, limit).await?)
    })
})];

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::super::testkit::*;

    fn task(project: i64, title: &str, description: &str) -> Value {
        json!({ "input": { "project_id": project, "title": title, "description": description, "status": "To Do", "priority": "Low" } })
    }

    fn task_ids(v: &Value, group: &str) -> Vec<i64> {
        v[group]["hits"].as_array().unwrap().iter().map(|h| h["task"]["id"].as_i64().unwrap()).collect()
    }

    /// Names, descriptions deep down, comments and events each land in their group, and a
    /// gappy name query finds the name.
    #[tokio::test]
    async fn finds_in_groups() {
        let db = test_db("search_groups").await;
        owner(&db).await;
        let p = seed(&db, "create_project", json!({ "input": { "name": "Household" } })).await["id"].as_i64().unwrap();
        let long = format!(
            "{} Remember the oat milk. ![image](data:image/png;base64,bWlsaw==)",
            "Plans for the week. ".repeat(30)
        );
        let shop = seed(&db, "create_task", task(p, "Shopping list", &long)).await["id"].as_i64().unwrap();
        let gallery = seed(&db, "create_task", task(p, "Write the invitations for the opening of the gallery", ""))
            .await["id"]
            .as_i64()
            .unwrap();
        for i in 0..5 {
            seed(
                &db,
                "create_comment",
                json!({ "input": { "task_id": gallery, "content": format!("note {i}: the caterer brings milk") } }),
            )
            .await;
        }
        seed(&db, "create_event", json!({ "input": { "title": "Market", "location": "Milk bar, Main St", "event_date": "2026-12-01T10:00:00Z", "all_day": true, "notification_enabled": false } })).await;

        let r = seed(&db, "get_search_results", json!({ "query": "milk" })).await;
        assert_eq!(task_ids(&r, "descriptions"), vec![shop], "a word deep in a description");
        let d = &r["descriptions"]["hits"][0];
        assert!(d["snippet"].as_str().unwrap().contains("oat milk"), "{d}");
        assert!(!d["snippet"].as_str().unwrap().contains("base64"), "{d}");
        assert_eq!(r["comments"]["total"], 5);
        assert_eq!(task_ids(&r, "comments"), vec![gallery; 3], "at most three comments per task");
        assert_eq!(r["comments"]["hits"][2]["more"], 2);
        assert_eq!(r["events"]["hits"][0]["field"], "location");
        assert_eq!(r["tasks"]["total"], 0);

        let r = seed(&db, "get_search_results", json!({ "query": "shplst" })).await;
        assert_eq!(task_ids(&r, "tasks"), vec![shop]);
        assert_eq!(r["tasks"]["hits"][0]["marks"], json!([[0, 2], [3, 4], [9, 10], [11, 13]]));
        let r = seed(&db, "get_search_results", json!({ "query": "gallery opening" })).await;
        assert_eq!(task_ids(&r, "tasks"), vec![gallery]);
        let r = seed(&db, "get_search_results", json!({ "query": "househld" })).await;
        assert_eq!(r["projects"]["hits"][0]["project"]["name"], "Household");
        let r = seed(&db, "get_search_results", json!({ "query": "  " })).await;
        assert_eq!(r["tasks"]["total"], 0);
        // A read: typing never pulses the other clients.
        assert_eq!(crate::events::invoke_pulse_kind("get_search_results"), None);
    }

    /// A task's name is context for its description and comments: a query split between the
    /// name and one body finds the body, with both marked, below whole matches.
    #[tokio::test]
    async fn the_name_is_context_for_its_bodies() {
        let db = test_db("search_context").await;
        owner(&db).await;
        let p = seed(&db, "create_project", json!({ "input": { "name": "Home" } })).await["id"].as_i64().unwrap();
        let kitchen = seed(&db, "create_task", task(p, "Kitchen renovation", "")).await["id"].as_i64().unwrap();
        let other = seed(&db, "create_task", task(p, "Paperwork", "")).await["id"].as_i64().unwrap();
        seed(&db, "create_comment", json!({ "input": { "task_id": kitchen, "content": "The invoice came today." } }))
            .await;
        seed(&db, "create_comment", json!({ "input": { "task_id": kitchen, "content": "Tiles are in." } })).await;
        seed(
            &db,
            "create_comment",
            json!({ "input": { "task_id": other, "content": "The kitchen invoice is paid." } }),
        )
        .await;
        let shop = seed(&db, "create_task", task(p, "Shopping list", "Bread, eggs and oat milk.")).await["id"]
            .as_i64()
            .unwrap();

        let r = seed(&db, "get_search_results", json!({ "query": "kitchen invoice" })).await;
        assert_eq!(task_ids(&r, "comments"), vec![other, kitchen], "the whole match first, then the split one");
        let split = &r["comments"]["hits"][1];
        assert_eq!(split["snippet"], "The invoice came today.");
        assert_eq!(split["marks"], json!([[4, 11]]));
        assert_eq!(split["name_marks"], json!([[0, 7]]));
        assert_eq!(r["tasks"]["total"], 0);

        let r = seed(&db, "get_search_results", json!({ "query": "shopping milk" })).await;
        assert_eq!(task_ids(&r, "descriptions"), vec![shop]);
        assert_eq!(r["descriptions"]["hits"][0]["name_marks"], json!([[0, 8]]));
        // Every word inside the name: it's in Tasks, and its bodies don't come along.
        let r = seed(&db, "get_search_results", json!({ "query": "kitchen renovation" })).await;
        assert_eq!(task_ids(&r, "tasks"), vec![kitchen]);
        assert_eq!(r["comments"]["total"], 0);
    }

    /// "+n more in this task" stays right when the row limit cuts a task's rows.
    #[tokio::test]
    async fn more_survives_the_limit() {
        let db = test_db("search_more").await;
        owner(&db).await;
        let p = seed(&db, "create_project", json!({ "input": { "name": "A" } })).await["id"].as_i64().unwrap();
        let t = seed(&db, "create_task", task(p, "t", "")).await["id"].as_i64().unwrap();
        for i in 0..4 {
            seed(
                &db,
                "create_comment",
                json!({ "input": { "task_id": t, "content": format!("walrus {i}"), "user_id": 1 } }),
            )
            .await;
        }
        let r = seed(&db, "get_search_results", json!({ "query": "walrus", "limit": 2 })).await;
        assert_eq!(r["comments"]["hits"].as_array().unwrap().len(), 2);
        assert_eq!(r["comments"]["hits"][0]["more"], 0);
        assert_eq!(r["comments"]["hits"][1]["more"], 2);
        assert!(r["comments"]["hits"][1]["author"].is_string(), "authors come in one query");
    }

    /// A task outside the reader's audience is absent by name, description and comment
    /// alike; so are other projects, binned tasks and unlinked events.
    #[tokio::test]
    async fn only_what_the_reader_may_see() {
        let db = test_db("search_visibility").await;
        owner(&db).await;
        let p = seed(&db, "create_project", json!({ "input": { "name": "A" } })).await["id"].as_i64().unwrap();
        let other = seed(&db, "create_project", json!({ "input": { "name": "B" } })).await["id"].as_i64().unwrap();
        let ana = member(&db, 8, &[(p, "admin")]).await;
        let mia = member(&db, 7, &[(p, "member")]).await;
        let open = seed(&db, "create_task", task(p, "Open walrus", "a walrus")).await["id"].as_i64().unwrap();
        let secret =
            seed(&db, "create_task", task(p, "Secret walrus", "the walrus plan")).await["id"].as_i64().unwrap();
        http(&db, ana, "set_task_visibility", json!({ "taskId": secret, "visibility": "admins" })).await.unwrap();
        seed(&db, "create_comment", json!({ "input": { "task_id": secret, "content": "walrus talk" } })).await;
        // A comment on the hidden task, tagged on the open one, shows under the open one.
        seed(
            &db,
            "create_comment",
            json!({ "input": { "task_id": secret, "content": "walrus update", "task_ids": [open] } }),
        )
        .await;
        seed(&db, "create_task", task(other, "Walrus elsewhere", "")).await;
        let binned = seed(&db, "create_task", task(p, "Binned walrus", "")).await["id"].as_i64().unwrap();
        seed(&db, "archive_task", json!({ "taskId": binned, "archived": true })).await;
        seed(&db, "create_event", json!({ "input": { "title": "Walrus day", "event_date": "2026-12-01T10:00:00Z", "all_day": true, "notification_enabled": false } })).await;

        let r = http(&db, mia, "get_search_results", json!({ "query": "walrus" })).await.unwrap();
        assert_eq!(task_ids(&r, "tasks"), vec![open]);
        assert_eq!(task_ids(&r, "descriptions"), vec![open]);
        assert_eq!(task_ids(&r, "comments"), vec![open]);
        assert_eq!(r["comments"]["hits"][0]["snippet"], "walrus update");
        assert_eq!(r["events"]["total"], 0, "an event linked to no project is the owner's");
        assert!(!r.to_string().contains("Secret") && !r.to_string().contains("talk"), "{r}");

        let r = http(&db, ana, "get_search_results", json!({ "query": "walrus" })).await.unwrap();
        assert_eq!(r["tasks"]["total"], 2, "the admin sees both, not B's or the binned one");
        assert_eq!(r["comments"]["total"], 2);
        let r = http(&db, owner(&db).await, "get_search_results", json!({ "query": "walrus" })).await.unwrap();
        assert_eq!(r["tasks"]["total"], 3, "the owner sees every project, never the Bin");
        assert_eq!(r["events"]["total"], 1);
    }
}
