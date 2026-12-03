# Ganban

A self-hosted project workspace for small teams on a tailnet: a host serves projects, tasks and files to desktop, web
and phone clients, and runs the team's agents.

## Language

### Commands

**Command**:
A named operation a client asks the host to run, such as `create_task` or `get_project_comment_board`. Every client
reaches data through commands.
_Avoid_: endpoint, RPC, action

**Access rule**:
The declaration of who may run a command: the owner only, a project admin, a member of the project the arguments point
at, or any member with the results filtered. A few commands need more: an admin of any project (the shared calendar and
address book), or the user the arguments name, themselves (personal settings and PINs, which the owner may also reset).
On a task, or anything on one, the caller must also be in the task's audience. Finance commands reach only the caller's
own entity, with no owner bypass. A command without an access rule is refused.
_Avoid_: permission check, policy, authorize arm

**Result filter**:
What trims a command's result so a non-owner sees only rows from projects they belong to, and only tasks in their
audience.
_Avoid_: post-scope, scope

**Authorship field**:
The argument of a command that says who did it, such as a comment's author or a task's assigner. Over HTTP the host
overwrites it with the signed-in user; the desktop app sends the selected local profile.
_Avoid_: user id stamping, actor

### Visibility

**Task visibility**:
Who among a project's members may see a task: those its area allows (the default), selected members, or admins only.
A member outside a task's audience finds it absent: not listed, not counted, not found.
_Avoid_: privacy, permissions, task ACL

**Audience**:
Everyone who can see a task: the owner, the project's admins, the task's assignees, and whoever its visibility admits.
_Avoid_: viewers, readers

**Restricted area**:
An area only its area members (and the audience everyone always is in) can see, together with the tasks that follow it.
_Avoid_: private area, locked area

**Area member**:
A project member associated with an area. In a restricted area, area members are who its tasks are visible to.
_Avoid_: area user, area team

### Shell

**Pinned tab**:
A project's tab (with its sub-view, e.g. a game tab's practice mode) pinned by a user to the global top bar, to reach it
from any project in one click or open it in its own window. Per user, stored on the host that owns the project.
_Avoid_: favourite, bookmark, pinned project (the sidebar's project pins are a different thing)

**Gilt**:
Ganban's visual design from November 2026 (`docs/dev/GILT.md`): Josefin Sans deco headings over Figtree text, thin gold
edges and corner marks on cards, diamond markers, square-ish 3px corners. Every theme wears it; each theme supplies
its own gold.
_Avoid_: skin, theme (a theme is a colour set; Gilt is the design every theme is drawn in)

**Share link**:
A public link to a fixed set of a task's or a project's files (made from the task's Files tab or Project > Files), for someone outside the team: no account, an expiry, optionally a
password, revocable, with a download count (ADR 0006).
_Avoid_: public file, shared file (a "shared" file is one stored on the host, as opposed to a member's local copy)

**Share door**:
The host's second listener, which serves only share links and is the one part published to the internet (ADR 0006).
_Avoid_: public server, gateway

**File ticket**:
A URL that opens one stored file for one team member for a few minutes, so a player (video, audio, a PDF) can fetch
it without the sign-in. Made on the host for whoever may read the file, and checked again on every request
(`crates/server/src/file_bytes.rs`).
_Avoid_: share link (that's for someone outside the team), download token (a device token is a sign-in)

**Update channel**:
What a build of the apps is, fixed when it's built: `host` (built by a host), `github` (built for the repo's GitHub
Releases) or none (a dev build). It sets the default **update source** (ADR 0008, ADR 0011).
_Avoid_: release track

**Update source**:
Where a device's app updates from, chosen per device in Settings → Updates: GitHub Releases or This server (the paired
host's builds). The build's update channel is only the default (ADR 0011).
_Avoid_: update channel (that's the build's), update server

**Update offer**:
A newer version a check found, shown to the user with its patch notes; it downloads only on **Download and install**,
and **Later** or **Skip this version** keep it quiet (ADR 0012). A check never downloads.
_Avoid_: auto-update, update ready (that's after the download)

**Patch notes**:
What a version fixed and added, as the user reads it: the entries of its section in `CHANGELOG.md`, shown in the
update offer, once as "What's new" after an update, and in Settings → Updates → Patch notes (ADR 0012).
_Avoid_: changelog, release notes (in the UI; `CHANGELOG.md` is the file they come from)

**Side pane**:
The resizable panel on the right of Home, the calendar and a project's tasks that shows the selected task or event
in an editor. Its width is shared by every view and remembered per device.
_Avoid_: drawer, inspector, detail panel

**File viewer**:
A stored file shown inside Ganban, in the side pane or a window of its own: Markdown and text (editable), code, web
pages (sealed: no access to Ganban, scripts off until switched on), PDFs, images, video and audio. It opens from
wherever a file is listed or linked. In the Files tab it covers the file details; it can widen or fill the view.
_Avoid_: preview (that is the small image in the file details), file reader

**Leap**:
Working without the mouse: press the leader key and everything in view that can be clicked or typed into gets a
two-letter label, named after it where it can be (Tasks = TA); type the label and that thing does what a click would.
The leader labels where you are (an open dialog, the search's pane, a side pane); pressed twice, the whole window.
Part of the single-key shortcuts, which are off until switched on in Settings › Keyboard, per device.
_Avoid_: hints, jump, link hints, quick nav

**Leader key**:
The key that starts leap: `f` unless changed in Settings › Keyboard. It never acts while the focus is in a field.
_Avoid_: hotkey, prefix (a prefix is the first key of a two-key shortcut such as `g h`)

**Vim keys** (in text fields):
Neovim's modes and keys inside a multi-line field (a description, a comment, a note, a chat box), switched on apart
from the single keys in Settings › Keyboard, per device. A field starts in Insert; Esc gives Normal, Esc again leaves
the field. The field's register and undo are its own.
_Avoid_: vim mode (the mode is Normal, Insert or Visual), modal editing

### Tasks

**Repeating task**:
A task with a repeat rule: every N days, weeks, months or years, and the day it next comes back. On that day (the
host's calendar day) a Done task becomes To Do again; any other status is left alone. Either way the day moves on
along a fixed rhythm, not counted from when it was ticked. It stays the same task, with its comments, files and time.
_Avoid_: recurring task, fifth status, series (that's a repeating event)

### Calendar

**Series**:
A repeating event: one stored event (its master) with a repeat rule, the days it skips (`exdates`) and how it ends
(never, on a date, after N times). The Repeating view lists one row per series.
_Avoid_: recurring event row, master (except in code)

**Occurrence**:
One day of a series, worked out from the rule on the client, never stored. It is picked, copied and changed on its
own: a change asks "This event / This and following / All events". "This event" skips the day and, for an edit or a
past mark, puts a one-off copy in its place (`series_id` names the series). "This and following" ends the series the
day before and starts a new one.
_Avoid_: instance, recurrence (the rule)

### Tabs

**Save slot**:
One per-user `tab_user_state` row keyed `<tab>:<slot>`, with its own 128 KB wall. A tab with independent parts (a
game and its log, say) gives each its own slot, so one part's growth never pushes another's save over the cap.
_Avoid_: save file, blob

**Tab module**:
A tab in its own folder that registers itself through `src/tabs/<folder>/module.tsx` (`src/tabs/modules.ts`): panel,
icon, sub-views, pages and settings cards. A build without the folder has no such tab and nothing breaks.
_Avoid_: plugin (tabs are compiled in; nothing installs at run time)

### Finance

**Entity**:
The personal reporting entity whose books Finance keeps: one per user, private to them (ADR 0009). Its functional
currency, chart and entries belong to it alone.
_Avoid_: ledger, book, finance account

**Functional currency**:
The currency an entity's books balance in (euros unless the user picks another). Amounts in other currencies are
translated into it at the spot rate of their date.
_Avoid_: base currency, home currency

**Ledger account**:
One account of an entity's chart: an asset, a liability, equity, income or an expense. Every line of a journal entry
posts to one.
_Avoid_: GL account, account (alone, it means a financial account)

**Category**:
An income or expense ledger account, as everyday screens show it ("Groceries", "Salary"). Categorising a bank line
picks the ledger accounts on its other side.
_Avoid_: tag, label, bucket

**Financial account**:
A bank, savings, card, cash or loan account the user holds, with its own ledger account: an asset, or a liability
for a card or a loan.
_Avoid_: bank account (it may be a card or cash), wallet

**Source line**:
One row of an imported statement, kept as it came. It is the evidence a journal entry is built from, and how a
re-import knows the row is already in.
_Avoid_: transaction, statement row (in code), import row

**Journal entry**:
A dated set of lines, debits and credits, that balances in the functional currency. An imported one is posted as
soon as it has a category (categorised means done); one that needs the user waits in the inbox as a draft.
_Avoid_: transaction, booking, posting (posting is the step from draft to posted, which the app takes)

**Transfer pair**:
Two journal entries that are the two sides of one move between the user's own financial accounts (or one currency
exchange), matched so the move nets to zero instead of counting as income and spending.
_Avoid_: match, link, internal transaction

**Payee**:
Who a bank line was paid to or came from, as one row with a name, a default category and the spellings it goes
by. The raw text stays on the source line; the payee is what the screens show and what files the line.
_Avoid_: merchant (in code), vendor, counterparty

**Alias**:
One spelling key of a payee: the certain key of a raw payee or description ("WOΛT", "Wolt" and "WOLT*ORDER 128" are
one key, `wolt`). An import resolves raw text through the aliases; an unknown key makes a new payee. Merging moves
aliases and remembers where each came from, so a split gives them back.
_Avoid_: synonym, variant, spelling (in code)

**Default category**:
The category a payee's lines are filed under without asking. Set the first time the user categorises one of its
lines, unless the payee asks every time; filing a later line differently changes it only when the user says so.
_Avoid_: rule (a rule is a condition on any line), auto-category

**Unsorted history**:
Old lines (before the import's history cut-off, 90 days by default) that no rule, default or suggestion filed:
posted to Uncategorised so they leave the inbox, and listed by payee, the largest first, to sort when the user
likes.
_Avoid_: backlog, archive, old inbox

**Unconfirmed account**:
A financial account the import made for the other side of a move (a pocket, a balance in another currency) whose
own statement has never been imported, so its balance is only what the other side sent.
_Avoid_: estimated account, virtual account

**Payee group**:
The inbox's drafts from one merchant in one direction (money spent, or money received), as the host groups them
so one pick sorts them all. The merchant is the payee, else the description without digits and punctuation.
_Avoid_: merchant group, cluster, bucket

**Personal chat**:
A chat in the user's personal container, listed under "Personal" in the chat list. Only its user sees it, the host
owner included, and it's the one place the assistant may read their finances, on a local model.
_Avoid_: private chat (a project chat is private to its author until shared), finance chat

**Period close**:
Locking a month of an entity's books once it's reported. Entries in a closed period can't be edited or deleted; a
correction is a dated reversal in an open period.
_Avoid_: lock, freeze, month end (month end is the date; closing is the act)
