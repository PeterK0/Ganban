//! The search: one query over task names, descriptions, comments, events and projects,
//! answered in groups.
//!
//! The caller passes the reader's [`Scope`] (what task visibility and membership let them
//! see); everything outside it is absent, by name, description and comment alike. Binned
//! (archived) tasks, events and projects, and the hidden personal projects, stay out.
//! Matching is [`crate::fuzzy`]'s.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::db::Db;
use crate::error::Result;
use crate::fuzzy::{marks_u16, readable, snippet, Hit, Prepared, Query};
use crate::models::{Event, Project, Task};

/// How many letters a snippet shows.
const SNIPPET: usize = 140;

/// What the reader may see. `None` is everything (the owner).
#[derive(Debug, Clone, Default)]
pub struct Scope {
    pub projects: Option<HashSet<i64>>,
    pub tasks: Option<HashSet<i64>>,
    pub events: Option<HashSet<i64>>,
}

fn allows(set: &Option<HashSet<i64>>, id: i64) -> bool {
    set.as_ref().is_none_or(|s| s.contains(&id))
}

/// One group of results: how many matched, and the best of them.
#[derive(Debug, Serialize)]
pub struct Group<T> {
    pub total: usize,
    pub hits: Vec<T>,
}

impl<T> Default for Group<T> {
    fn default() -> Self {
        Group { total: 0, hits: Vec::new() }
    }
}

/// A task whose name matched. `marks` are UTF-16 ranges in its title.
#[derive(Debug, Serialize)]
pub struct TaskHit {
    pub task: Task,
    pub project_name: String,
    pub marks: Vec<[u32; 2]>,
}

/// A task whose description matched: a readable snippet around the match.
#[derive(Debug, Serialize)]
pub struct DescriptionHit {
    pub task: Task,
    pub project_name: String,
    pub snippet: String,
    pub marks: Vec<[u32; 2]>,
    /// UTF-16 ranges in the task's title, when some words matched there.
    pub name_marks: Vec<[u32; 2]>,
}

/// A comment that matched, shown under a task the reader can see.
#[derive(Debug, Serialize)]
pub struct CommentHit {
    pub task: Task,
    pub project_name: String,
    pub comment_id: i64,
    pub author: Option<String>,
    pub created_at: String,
    pub snippet: String,
    pub marks: Vec<[u32; 2]>,
    /// UTF-16 ranges in the task's title, when some words matched there.
    pub name_marks: Vec<[u32; 2]>,
    /// On the last row shown for a task: how many more of its comments matched.
    pub more: usize,
}

/// An event that matched: in its title (`marks`), or its description or location
/// (`snippet`).
#[derive(Debug, Serialize)]
pub struct EventHit {
    pub event: Event,
    pub field: &'static str,
    pub marks: Vec<[u32; 2]>,
    pub snippet: Option<String>,
    pub snippet_marks: Vec<[u32; 2]>,
}

/// A project that matched: in its name (`marks`) or description (`snippet`).
#[derive(Debug, Serialize)]
pub struct ProjectHit {
    pub project: Project,
    pub marks: Vec<[u32; 2]>,
    pub snippet: Option<String>,
    pub snippet_marks: Vec<[u32; 2]>,
}

#[derive(Debug, Default, Serialize)]
pub struct Results {
    pub tasks: Group<TaskHit>,
    pub descriptions: Group<DescriptionHit>,
    pub comments: Group<CommentHit>,
    pub events: Group<EventHit>,
    pub projects: Group<ProjectHit>,
}

/// At most this many comment rows per task.
const COMMENTS_PER_TASK: usize = 3;

type TaskRow = (i64, i64, String, Option<String>, Option<String>, String);
type CommentRow = (i64, i64, Option<i64>, String, String);

/// Search for `query`, keeping the best `limit` of each group.
pub async fn search(db: &Db, query: &str, scope: &Scope, limit: usize) -> Result<Results> {
    let q = Query::new(query);
    if q.is_empty() {
        return Ok(Results::default());
    }

    // Projects: live, listed, and the reader's.
    let projects: Vec<(i64, String, Option<String>)> =
        sqlx::query_as("SELECT id, name, description FROM projects WHERE archived = 0 AND personal_user_id IS NULL")
            .fetch_all(db)
            .await?;
    let projects: Vec<_> = projects.into_iter().filter(|(id, ..)| allows(&scope.projects, *id)).collect();
    let project_name: HashMap<i64, &str> = projects.iter().map(|(id, n, _)| (*id, n.as_str())).collect();

    // Tasks: live, in those projects, and in the reader's audience.
    let tasks: Vec<TaskRow> =
        sqlx::query_as("SELECT id, project_id, title, prefix, description, updated_at FROM tasks WHERE archived = 0")
            .fetch_all(db)
            .await?;
    let tasks: Vec<TaskRow> =
        tasks.into_iter().filter(|t| project_name.contains_key(&t.1) && allows(&scope.tasks, t.0)).collect();
    let live: HashMap<i64, usize> = tasks.iter().enumerate().map(|(i, t)| (t.0, i)).collect();

    // Names, then descriptions. A task's name is context for its description and comments:
    // a query split between the name and the body finds the body (ranked below whole
    // matches), unless the name alone matches it, when the task is in Tasks.
    let titles: Vec<Prepared> = tasks.iter().map(|t| Prepared::new(&t.2)).collect();
    let mut named = vec![false; tasks.len()];
    let body_hit = |i: usize, named: &[bool], text: &str| {
        let body = Prepared::new(text);
        if named[i] {
            q.text(&body)
        } else {
            q.text_in(&titles[i], &body)
        }
    };
    let mut names: Vec<(Hit, usize)> = Vec::new();
    let mut descriptions: Vec<(Hit, usize, String)> = Vec::new();
    for (i, (_, _, title, prefix, description, _)) in tasks.iter().enumerate() {
        if let Some(hit) = name_hit(&q, title, prefix.as_deref()) {
            names.push((hit, i));
            named[i] = true;
        }
        if let Some(d) = description.as_deref().filter(|d| !d.trim().is_empty()) {
            let text = readable(d);
            if let Some(hit) = body_hit(i, &named, &text) {
                descriptions.push((hit, i, text));
            }
        }
    }
    let recent = |i: usize| std::cmp::Reverse(tasks[i].5.clone());
    names.sort_by_cached_key(|(h, i)| (h.rank(), recent(*i)));
    descriptions.sort_by_cached_key(|(h, i, _)| (h.rank(), recent(*i)));

    // Comments: each under a task the reader can see. A comment shows under its home task,
    // else a task it, or a comment above it in its thread, is tagged on.
    // One row of JSON: twenty thousand comments arrive in a few milliseconds, where a row
    // each costs thirty.
    let (comments,): (String,) = sqlx::query_as(
        "SELECT json_group_array(json_array(id, task_id, parent_id, content, created_at)) FROM comments",
    )
    .fetch_one(db)
    .await?;
    let comments: Vec<CommentRow> = serde_json::from_str(&comments)?;
    let tag_rows: Vec<(i64, i64)> =
        sqlx::query_as("SELECT comment_id, task_id FROM comment_tasks ORDER BY id").fetch_all(db).await?;
    let mut tags: HashMap<i64, Vec<i64>> = HashMap::new();
    for (c, t) in tag_rows {
        tags.entry(c).or_default().push(t);
    }
    let parent: HashMap<i64, (i64, Option<i64>)> = comments.iter().map(|c| (c.0, (c.1, c.2))).collect();
    let shown_under = |id: i64| -> Option<usize> {
        let mut at = Some(id);
        for _ in 0..64 {
            let c = at?;
            let (home, up) = *parent.get(&c)?;
            if let Some(&i) = live.get(&home) {
                return Some(i);
            }
            if let Some(&i) = tags.get(&c).into_iter().flatten().find_map(|t| live.get(t)) {
                return Some(i);
            }
            at = up;
        }
        None
    };
    let mut comment_hits: Vec<(Hit, usize, usize, String)> = Vec::new();
    for (ci, (id, _, _, content, ..)) in comments.iter().enumerate() {
        let Some(ti) = shown_under(*id) else { continue };
        let text = readable(content);
        if let Some(hit) = body_hit(ti, &named, &text) {
            comment_hits.push((hit, ci, ti, text));
        }
    }
    comment_hits.sort_by_cached_key(|(h, ci, ..)| (h.rank(), std::cmp::Reverse(comments[*ci].4.clone())));

    // Events and projects.
    let events: Vec<(i64, String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT id, title, description, location FROM events WHERE archived = 0").fetch_all(db).await?;
    let mut event_hits: Vec<(Hit, i64, &'static str, Option<String>)> = Vec::new();
    for (id, title, description, location) in events.iter().filter(|e| allows(&scope.events, e.0)) {
        if let Some(hit) = q.name(&Prepared::new(title)) {
            event_hits.push((hit, *id, "title", None));
            continue;
        }
        let fields = [("description", description.as_deref().map(readable)), ("location", location.clone())];
        let best = fields
            .into_iter()
            .filter_map(|(f, t)| t.and_then(|t| q.text(&Prepared::new(&t)).map(|h| (h, *id, f, Some(t)))))
            .min_by_key(|(h, ..)| h.rank());
        event_hits.extend(best);
    }
    event_hits.sort_by_key(|(h, ..)| h.rank());

    let mut project_hits: Vec<(Hit, i64, Option<String>)> = Vec::new();
    for (id, name, description) in &projects {
        if let Some(hit) = q.name(&Prepared::new(name)) {
            project_hits.push((hit, *id, None));
        } else if let Some(d) = description.as_deref().map(readable) {
            if let Some(hit) = q.text(&Prepared::new(&d)) {
                project_hits.push((hit, *id, Some(d)));
            }
        }
    }
    project_hits.sort_by_key(|(h, ..)| h.rank());

    // The rows to send: full tasks, events and projects for the hits kept.
    let mut out = Results::default();
    let mut comment_rows: Vec<(&(Hit, usize, usize, String), usize)> = Vec::new();
    let mut per_task: HashMap<usize, usize> = HashMap::new();
    for h in &comment_hits {
        *per_task.entry(h.2).or_default() += 1;
    }
    let mut shown: HashMap<usize, usize> = HashMap::new();
    for h in &comment_hits {
        let n = shown.entry(h.2).or_default();
        if *n < COMMENTS_PER_TASK && comment_rows.len() < limit {
            *n += 1;
            comment_rows.push((h, 0));
        }
    }
    // "+n more in this task" goes on each task's last row shown, wherever the limit cut it.
    let mut counted = HashSet::new();
    for (h, more) in comment_rows.iter_mut().rev() {
        if counted.insert(h.2) {
            *more = per_task[&h.2] - shown[&h.2];
        }
    }
    let wanted: HashSet<i64> = names
        .iter()
        .take(limit)
        .map(|(_, i)| *i)
        .chain(descriptions.iter().take(limit).map(|(_, i, _)| *i))
        .chain(comment_rows.iter().map(|((_, _, i, _), _)| *i))
        .map(|i| tasks[i].0)
        .collect();
    let full = tasks_by_id(db, &wanted).await?;
    let task_of = |i: usize| full.get(&tasks[i].0).cloned();
    let pname = |i: usize| project_name.get(&tasks[i].1).unwrap_or(&"").to_string();

    out.tasks.total = names.len();
    for (hit, i) in names.iter().take(limit) {
        if let Some(task) = task_of(*i) {
            out.tasks.hits.push(TaskHit { marks: marks_u16(&task.title, &hit.marks), task, project_name: pname(*i) });
        }
    }
    out.descriptions.total = descriptions.len();
    for (hit, i, text) in descriptions.iter().take(limit) {
        if let Some(task) = task_of(*i) {
            let (snippet, marks) = snippet(text, &hit.marks, SNIPPET);
            let name_marks = marks_u16(&task.title, &hit.name_marks);
            out.descriptions.hits.push(DescriptionHit { task, project_name: pname(*i), snippet, marks, name_marks });
        }
    }
    out.comments.total = comment_hits.len();
    let authors = comment_authors(db, comment_rows.iter().map(|((_, ci, ..), _)| comments[*ci].0)).await?;
    for ((hit, ci, ti, text), more) in comment_rows {
        if let Some(task) = task_of(*ti) {
            let c = &comments[*ci];
            let (snippet, marks) = snippet(text, &hit.marks, SNIPPET);
            let name_marks = marks_u16(&task.title, &hit.name_marks);
            out.comments.hits.push(CommentHit {
                task,
                project_name: pname(*ti),
                comment_id: c.0,
                author: authors.get(&c.0).cloned().flatten(),
                created_at: c.4.clone(),
                snippet,
                marks,
                name_marks,
                more,
            });
        }
    }

    out.events.total = event_hits.len();
    for (hit, id, field, text) in event_hits.into_iter().take(limit) {
        let event = crate::ops::get_event(db, id).await?;
        let (marks, snippet, snippet_marks) = match text {
            None => (marks_u16(&event.title, &hit.marks), None, Vec::new()),
            Some(t) => {
                let (s, m) = snippet(&t, &hit.marks, SNIPPET);
                (Vec::new(), Some(s), m)
            }
        };
        out.events.hits.push(EventHit { event, field, marks, snippet, snippet_marks });
    }
    out.projects.total = project_hits.len();
    for (hit, id, text) in project_hits.into_iter().take(limit) {
        let project: Project = sqlx::query_as("SELECT * FROM projects WHERE id = ?").bind(id).fetch_one(db).await?;
        let (marks, snippet, snippet_marks) = match text {
            None => (marks_u16(&project.name, &hit.marks), None, Vec::new()),
            Some(t) => {
                let (s, m) = snippet(&t, &hit.marks, SNIPPET);
                (Vec::new(), Some(s), m)
            }
        };
        out.projects.hits.push(ProjectHit { project, marks, snippet, snippet_marks });
    }
    Ok(out)
}

/// A task's name hit: its title, or its prefix and title together ("WEB-12 login"), with the
/// marks in the title.
fn name_hit(q: &Query, title: &str, prefix: Option<&str>) -> Option<Hit> {
    if let Some(hit) = q.name(&Prepared::new(title)) {
        return Some(hit);
    }
    let prefix = prefix.map(str::trim).filter(|p| !p.is_empty())?;
    let both = format!("{prefix} {title}");
    let mut hit = q.name(&Prepared::new(&both))?;
    let cut = prefix.len() + 1;
    hit.marks = hit.marks.into_iter().filter(|m| m.0 >= cut).map(|(a, b)| (a - cut, b - cut)).collect();
    Some(hit)
}

/// Who wrote each comment, in one query: the agent that authored it, else the person.
async fn comment_authors(db: &Db, ids: impl Iterator<Item = i64>) -> Result<HashMap<i64, Option<String>>> {
    let ids: Vec<i64> = ids.collect();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let sql = format!(
        "SELECT c.id, COALESCE(mp.name, u.full_name) FROM comments c LEFT JOIN users u ON u.id = c.user_id \
         LEFT JOIN model_profiles mp ON mp.id = c.profile_id WHERE c.id IN ({})",
        vec!["?"; ids.len()].join(",")
    );
    let mut query = sqlx::query_as::<_, (i64, Option<String>)>(&sql);
    for id in &ids {
        query = query.bind(id);
    }
    Ok(query.fetch_all(db).await?.into_iter().collect())
}

async fn tasks_by_id(db: &Db, ids: &HashSet<i64>) -> Result<HashMap<i64, Task>> {
    let mut out = HashMap::new();
    let ids: Vec<i64> = ids.iter().copied().collect();
    for chunk in ids.chunks(400) {
        let marks = vec!["?"; chunk.len()].join(",");
        let sql = format!("SELECT * FROM tasks WHERE id IN ({marks})");
        let mut query = sqlx::query_as::<_, Task>(&sql);
        for id in chunk {
            query = query.bind(id);
        }
        for t in query.fetch_all(db).await? {
            out.insert(t.id, t);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod speed {
    use super::*;

    /// Times the search on a generated database: 5,000 tasks (some with long descriptions),
    /// 20,000 comments. `cargo test --release -p ganban-core search_speed -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn search_speed() {
        let path = std::env::temp_dir().join(format!("ganban_search_speed_{}.db", std::process::id()));
        for ext in ["db", "db-wal", "db-shm"] {
            let _ = std::fs::remove_file(path.with_extension(ext));
        }
        let db = crate::init_db(&path).await.unwrap();
        let words = [
            "plan",
            "budget",
            "invoice",
            "garden",
            "kitchen",
            "call",
            "email",
            "draft",
            "review",
            "gallery",
            "opening",
            "shopping",
            "list",
            "receive",
            "parcel",
            "meeting",
            "notes",
            "design",
            "Café",
            "travel",
            "insurance",
        ];
        let w = |i: usize| words[i % words.len()];
        let mut tx = db.begin().await.unwrap();
        for p in 0..20 {
            sqlx::query(
                "INSERT INTO projects (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))",
            )
            .bind(format!("Project {p} {}", w(p * 7)))
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        let para = "We talked about the plan for next week and agreed on the order of things to do before the trip. ";
        for t in 0..5000usize {
            let description = match t % 5 {
                0 => format!("{}{} ![image](data:image/png;base64,{})", para.repeat(20), w(t * 3), "QUJD".repeat(2000)),
                1 | 2 => format!("{} {} {}", para, w(t), w(t + 5)),
                _ => String::new(),
            };
            sqlx::query(
                "INSERT INTO tasks (project_id, title, description, status, priority, created_at, updated_at) \
                 VALUES (?, ?, ?, 'To Do', 'Low', datetime('now'), datetime('now'))",
            )
            .bind((t % 20 + 1) as i64)
            .bind(format!("{} the {} for {} {t}", w(t), w(t * 5 + 1), w(t * 11 + 2)))
            .bind(description)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        for c in 0..20000usize {
            sqlx::query("INSERT INTO comments (task_id, content, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))")
                .bind((c % 5000 + 1) as i64)
                .bind(format!("{} about the {} and the {}; {}", w(c), w(c * 3 + 1), w(c * 7 + 4), &para[..(c % 90)]))
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        tx.commit().await.unwrap();

        let scope = Scope::default();
        for q in ["milk", "gallery", "shplst", "recieve", "plan budget", "cafe", "zzzz", "the"] {
            let mut best = u128::MAX;
            for _ in 0..3 {
                let t = std::time::Instant::now();
                let r = search(&db, q, &scope, 50).await.unwrap();
                best = best.min(t.elapsed().as_micros());
                drop(r);
            }
            let r = search(&db, q, &scope, 50).await.unwrap();
            println!(
                "{q:>12}: {:>6.1} ms  tasks {} descriptions {} comments {}",
                best as f64 / 1000.0,
                r.tasks.total,
                r.descriptions.total,
                r.comments.total
            );
        }
    }
}
