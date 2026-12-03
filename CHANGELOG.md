# Changelog

All notable changes to Ganban are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Apps that update from their host carry a build number as the patch version (`1.0.<commit count>`; see
[ADR 0007](docs/design/adr/0007-clients-update-from-the-host.md)). The entries below are for the tagged releases.

## [Unreleased]

## [1.0.15] - 2026-12-03

### Added

- **Open files inside Ganban.** Markdown, text and code, web pages, PDFs, images, video and audio open in the side
  pane: double-click a file in Files, press Enter on it, or click a file link in a description or a comment. ⤢ fills
  the window and ↗ opens the file in a window of its own, so a video can play while you work.
- **Edit a Markdown or text file in place** and save it back (⌘/Ctrl+Enter). If the file changed since you opened
  it, you choose whose version to keep. The vim keys work there too when they are on.
- **Web pages open sealed off from Ganban:** they can't reach the app or your sign-in, their scripts are off until
  you switch them on for that file, and they get no network either way. A page's own relative files don't load.
  In the desktop app on Windows and Linux a page's scripts never run inside the app; it offers to open the page in
  your browser.
- **Zoom in the viewer:** − and + in its bar (a click on the percentage resets it), ⌘/Ctrl with + − 0, or a pinch,
  for Markdown, text, code, web pages, PDFs and images. Each kind remembers its zoom on this device.
- **Desktop app: video and audio stored on another host play through the app,** and a download goes straight to
  the place you choose, with progress, instead of through memory.
- **Video and audio play and seek** with your system's own player and a speed control. A format it can't play says
  so and offers the download. Big downloads in a browser or on the phone no longer fill memory first.
- **Vim keys in text fields.** Turn on Settings › Keyboard › "Vim keys in text fields" (off by default, its own
  switch). Descriptions, comments, notes and chat boxes then take Neovim's keys: a field starts in Insert, Esc
  gives Normal (a gold block cursor and a NORMAL mark in the corner), Esc again leaves the field. Moves and counts,
  d / c / y with moves and text objects (ciw, di", dap), the dot, undo and redo, Visual mode and / search work as in
  Neovim. One-line boxes stay plain.
- **Move between panes with Ctrl+W then h, l or w,** as in vim (desktop app): the sidebar, the list and the open task.
  The pane you're in has a thin gold edge, **f** labels it and the scroll keys scroll it. **e** shows or hides the
  task pane and **Ctrl+W c** closes it; both save first.
- **Settings › Keyboard has a search box,** and so has the **?** list.

### Changed

- **Leap's labels are tidier.** A row's labels (the top bar, a project's tabs, a toolbar) sit on one line, none
  covers the window's own buttons, a task's description has a label that puts the cursor in it, and leaping or going
  elsewhere closes a menu you opened.

### Fixed

- **A project's Home no longer overflows a narrower window.** With long task or chat titles in its cards, the page
  was laid out wider than the window and cut off on the right (seen on a 14-inch MacBook).
- **"What's new" and the ? shortcut list scroll again,** and so does any other long dialog: a dialog sized by its
  content was cut off at the bottom instead of scrolling.
- **Vim keys: the view follows the cursor.** gg, G, counted moves, search and undo bring the cursor's line into view
  in the field, the task pane or the dialog, and Ctrl+d / Ctrl+u move the view with it.
- **Hiding the editor pane saves the open task or event.** The Show editor / Hide editor button used to hide it
  without saving.

## [1.0.14] - 2026-11-28

### Added

- **Work without the mouse.** Turn on Settings › Keyboard (it is off by default). Press **f** and every button, tab,
  row and field in view gets a small two-letter label named after it (Tasks = TA, Home = HO); type the label to
  press that thing. With a dialog, a task or an event open, **f** labels only what is inside it and **f f** labels
  the whole window. Labels never sit on each other or on a neighbouring button. No single key ever acts while you
  type, and Esc leaves a field first.
- **Single-key shortcuts, behind the same switch:** **g h**, **g p**, **g e**… go to a view; **j k d u**, **g g** and
  **G** scroll; **/** searches; **n** makes a task; **t** starts or stops the timer on the open task; **[** and **]**
  move between a project's tabs; **?** shows the list. Each can be changed in Settings › Keyboard, which also lists
  the shortcuts the app already had. With a Cyrillic layout active the keys work by their position.
- **Keys for tasks, behind the same switch:** with a task open beside a list, **Shift+J** opens the next task and
  **Shift+K** the one before; **s t**, **s p**, **s d** and **s b** mark the open task To Do, In Progress, Done or
  Blocked and save it.
- **⌘/Ctrl+Enter saves the open task or event, and posts the comment you're writing.**
- **Home and a project's Home have New task, New event and New area.** Each asks for the project first, and nothing
  can be created without one. On Home filtered to one project, and on a project's own Home, the project is filled in.
- **On the phone, the + on the home screen creates a task, an event, an area or a project.** The first three ask for
  their project first.
- **A task can repeat.** In a task's Repeat row, choose every N days, weeks, months or years and the day it next comes
  back. When it's done it waits, marked "↻ back 5 Dec", and on that day the host sets it to To Do again and the bell
  tells you, even with every app closed. It stays the same task, with its description, comments and files. The days
  keep a fixed rhythm (every second Saturday), counted on the host's calendar; a task that isn't done on its day is
  left as it is.
- **PDF Studio: the section list follows the document.** As you scroll, the section you're reading is marked and kept
  in view. A Follow switch turns that off when you want to look around and come back.
- **PDF Studio: a search box over the PDF lists.** It filters by name as you type: any word order, any case, accents
  ignored.
- **PDF Studio: Section, Excerpt and Annex.** A section is numbered inside its chapter (1.1, 1.2). An excerpt is a
  page or a few inside a chapter, saved as a file of its own without ending the chapter. An annex or appendix is
  counted on its own (Annex A, B…), and a title starting with Annex or Appendix is recognised as one, so such a file
  is now named `Annex-A_…` where it used to be `00_…`.
- **PDF Studio: a section can start mid-page (½).** The section before it then ends on that same page, so the shared
  page is in both files. Kinds and marks are kept in the structured PDF and come back when you reopen it.

### Changed

- **Search finds things.** It used to miss a word that sat past about the 35th letter of a name, a description or a
  comment, which was most of them. It now finds words anywhere, in any order, forgives a typo, and finds a name from
  a few of its letters ("shplst" finds Shopping list). A word from a task's name and a word from its description or
  one of its comments find it together.
- **Search results come in groups:** Tasks, Descriptions, Comments, Events and Projects, with the matching words
  marked and a snippet around them. ↑ and ↓ move through them and Enter opens one; a comment opens its task with the
  comment in view. Every connected workspace is searched. The phone's More › Search works the same way and now
  searches comments too.
- **Search no longer loads every task and comment when the app opens.** It asks the host as you type.
- **The host monitor reads the GPU only while you're looking at it** (the Bridge's host health, the vitals popover),
  so its GPU line has gaps where nobody looked. The chip in the top bar no longer starts a reading by itself.

### Fixed

- **A task opened from the search no longer covers the top bar or dims the whole window.** Its pane sits under the
  bar, so the search, the workspace switcher and the window's controls stay in reach; Esc or a click beside it closes
  it. A result that was deleted in the meantime says so.
- **With several workspaces connected, a task, event or project is always read and saved on its own workspace.**
  Opened from Home, the Bin or a task window while another workspace was the active one, it showed that workspace's
  comments and files for the task with the same number, and Save, Delete and new comments changed that other task.
  Such an item now opens on its own workspace (the switcher shows the change), and everything an open task, event or
  project does (its comments, files, time, links and saves) goes to the workspace it came from, whatever is active.
- **A task window, a pinned tab in its own window and a second app window keep to their own workspace.** They used
  to follow the main window: after a switch there, their comments, files and saves went to the other workspace. A
  second app window starts on the workspace it was opened in, and its switcher moves only that window.
- **The Bin's "Delete forever" can no longer reach a task that isn't in the Bin.** The Bin's editor showed whatever
  task was selected elsewhere in the app, and deleting there removed it for good.
- **Windows: Ganban no longer starts `nvidia-smi` in the background or flashes console windows.** The app's built-in
  host read the GPU several times a minute, whether or not anyone looked, and every program it started opened a
  console window for a moment. On Windows the host monitor now shows no GPU figure, and every program starts without
  a window.
- **Sync: an edit made on this device that hasn't synced yet is no longer overwritten by the host's change without a
  conflict to review.** Whether the local row had changed was decided from timestamps, which could miss an edit made
  in the same millisecond or on a device whose clock ran behind.
- **PDF Studio: after Edit structure, the page box shows the page you're on.** It used to say 1 until the next
  scroll, so claiming a section's start could take page 1 by mistake.

## [1.0.13] - 2026-11-19

### Fixed

- **A task edited in two places no longer loses an edit silently.** When the two edits touch different fields, both
  are kept. When they touch the same field, the editor asks: Keep mine or Take the other. An edit cut off by a reload
  or a closed window comes back with that question the next time you open the task. The expanded description
  ("Open dialogue") saves the same way, and clearing a description there now clears it.
- **Saving no longer fails with "database is locked" when a background job writes at the same moment.** Imports, mail
  checks and the host's monitor write on their own clocks, and a save that read first and wrote later could be refused
  outright. Every write now waits its turn.
- **Linux: Open folder, Show in folder, opening a file and opening a link use your own default apps** (Dolphin on
  KDE). From the AppImage on Plasma 6 they used to open nothing, because the AppImage carried an old opener of its own.
- **Linux on KDE: choosing a file or a folder shows KDE's own dialog.**
- **Linux with NVIDIA's driver:** Ganban turns off a WebKit renderer that is known to leave the window blank there.
- **A pasted image lands where the cursor is.** It used to go to the end of the description, and the editor switched
  to the preview. The editor now stays open, with the cursor after the image.
- **The Filter & sort panel in Project › Tasks is never cut off.** With a narrow task list its right edge was hidden
  behind the task. Its status chips are all the same size now, so they line up.
- **The top bar no longer runs its texts together in a narrow window.** The counts give way first, then the host's
  stats, then the clock.
- **The file detail shows the date a file was added, without the time.**
- **A Finance import cut short by a server restart is no longer left "running".** The Import screen says which import
  stopped, and the next import finishes its lines.
- **"Update the server" runs the update script it has just pulled.** A fix to the updater itself used to take effect
  only on the update after.
- **Settings › Plug-ins: a switch you flip while the section is still loading no longer flips back.**
- **Settings › Updates says whether this device will get the desktop build the host just made.** A device that updates
  from GitHub Releases is told it won't, and offered the switch to This server. First-install downloads explains that
  the host's desktop build is an update for installed apps, not an installer.

### Changed

- **Finance: the inbox is now "To sort", and holds only what needs you.** Pick a category and the line is done; there
  is no Post step. Lines your payees and rules can file, and transfers Ganban matched, never wait there. Suggestions
  come pre-filled: one tap each, or "Accept all".
- **Finance: lines older than 90 days file themselves.** On an import they take what your payees, rules and
  suggestions know. The rest go to "Unsorted history", which you can work through by payee, biggest first, when you
  like. An inbox that is already large offers one "Tidy up".
- **Finance: a currency exchange counts as a move to your balance in that currency, not as spending.** The account it
  goes to is marked as not yet confirmed until you import that account's own statement.
- **Finance: your books are converted in the background after this update.** Payees are built from the lines you have,
  and lines that already had a category are filed. Importing waits until it's done, and the screens show how far it is.
- **Updates wait for you.** The desktop app only checks for a new version. It shows "Ganban 1.0.12 is available" with
  its patch notes and three choices: Download and install, Later, or Skip this version. Nothing downloads until you say
  so. The update to this version still arrives the old way, because the app you have now fetches it.
- **Ganban no longer carries built-in bank formats.** You map a bank's export once with the column wizard, and Ganban
  remembers the layout for the next import. Accounts and lines imported with an earlier version stay as they are.

### Added

- **Finance: one shop is one payee, whatever the bank writes.** "Corner Bakery", "CORNER BAKERY*ORDER 102" and "Corner
  Bakery Ltd" are one payee. Rename, merge and split payees, and take the merges Ganban suggests.
- **Finance: a payee remembers its category.** The first category you give a payee files its lines from then on, with
  Undo. Filing a later line differently asks: just this one, or change the default. A payee can be set to ask every
  time.
- **Finance: Payees & rules.** Every payee with its category, spellings and totals. Rules can be seen, made, edited
  and deleted.
- **Finance: a line can be a move to one of your own accounts,** including one whose statement you haven't imported,
  and its payee remembers that. Moves show under Transfers, with "Not a transfer" to take one back.
- **Finance import: a saved bank layout is recognised the next time,** and the column wizard starts from its own guess.
- **Patch notes.** See what's in an update before you take it, on the desktop, the phone and in the browser. After an
  update, a quiet "What's new" shows the new entries once, and Settings › Updates › Patch notes lists every version.
- **"Update the server" says what's coming** before it asks: how many commits, and the new patch notes.
- **Finance import reads files saved in Central European and Cyrillic code pages,** as well as Western and Greek.
- **Files: "Take every file out of the AI overview".** New files stay out of the AI overview unless you add them, but
  files uploaded before that default were still in. A project's admins can now take them all out in one step (Files ›
  Filter).

## [1.0.11] - 2026-11-06

### Fixed

- **The Linux AppImage starts on rolling distributions and runs natively on Wayland.** It used to stop at launch
  with "Could not create default EGL display: EGL_BAD_PARAMETER" on distributions with a newer graphics stack (Arch,
  CachyOS), because it carried its own Wayland libraries, and it forced X11. It now uses the system's.

### Added

- **An Arch Linux package.** `packaging/arch/PKGBUILD` builds `ganban-bin` from the released `.deb` (`makepkg -si`)
  on the system's own libraries. An app installed this way says it's updated by your package manager instead of
  updating itself.

## [1.0.10] - 2026-11-05

### Added

- **Choose where the app updates from.** Settings → Updates on the desktop and Settings → App update on Android have
  an "Updates from" choice: GitHub Releases or This server. Each source shows its latest version, or why it can't be
  chosen, and switching checks it at once. The desktop pins the server's update key and asks before trusting a new
  one; the phone offers a source only when its app is signed with the same certificate. Android version codes from
  1.0.10 on leave room for a server's builds between releases.
- **Finance: delete all finance data and start over.** Finance → Settings has a "Delete all finance data" section
  that shows what will go, with counts. Typing DELETE confirms it, and you can choose to keep your categorisation
  rules and saved import layouts.

## [1.0.9] - 2026-11-05

### Added

- **Finance: work a big inbox in minutes.** A new "By payee" view groups the inbox (thousands of lines become a
  few hundred payees). One click sorts a whole group and offers to remember it as a rule. "Post all matching" and
  "Categorise all matching as…" act on everything the filter matches, not just the loaded page. "Suggest categories
  for all unsorted" fills in suggestions group by group, on a local model.
- **Finance: an Import option** to post lines older than a chosen number of days straight away (off by default),
  so settled history can skip the inbox.
- **Finance: bulk review of transfers:** "Same money for all like this" and "Accept all at ≥ N%".

### Fixed

- **Finance: obvious transfers pair automatically.** Repeated pocket moves of the same amount (common with app banks)
  no longer pile up for review. Both sides of a move carry the same timestamp, and identical moves between the same
  two accounts are interchangeable. Transfers already waiting are re-checked and cleared on start.
- Finance: the inbox's date filters start empty ("Any date") instead of showing today to today.

## [1.0.8] - 2026-11-04

### Fixed

- **Finance: importing a long statement no longer locks up the host.** A big import (years of transactions)
  used to hold the database for its whole run, so the rest of Ganban failed with "database is locked" and the import
  itself timed out. Imports now run in the background in short steps, with a progress bar on the Import screen that
  survives a refresh. An interrupted import is safe to run again.
- **Finance: repeated and overlapping imports never duplicate transactions.** Importing the same year twice, or
  exports whose periods overlap, keeps each transaction once. Genuinely identical transactions on the same day (two
  identical coffees) are both kept. The same statement as CSV or Excel, or with its balance column hidden, is
  recognised as the same.
- The host's database now runs in WAL mode with a longer wait for busy moments, so reads don't wait on writes.

## [1.0.7] - 2026-11-04

### Added

- **Finance:** a personal ledger for your money. It's optional: turn it on in Settings → Plug-ins → Sections, and
  it appears in the sidebar and in the phone's More screen. Only you see it, the host's owner included.
  - Import statements from CSV or Excel. A bank's export goes through a column-mapping wizard that remembers the
    layout. Re-importing an overlapping export adds nothing.
  - Transfers between your own accounts and currency exchanges are paired automatically. Refunds count against
    the category of what you bought. Split a transaction across categories. Rules learn from your corrections.
  - Budgets per category, a forecast of the month's end balance with a likely range, recurring and planned items.
  - Double-entry accounting on IFRS principles underneath, with an Accounting view: the journal, manual journals
    in any currency, the trial balance, the chart of accounts, month-end close with currency revaluation (IAS 21),
    and costs spread over months.
  - Four statements (financial position, profit or loss, cash flows, changes in net worth), monthly or yearly with
    comparatives, exportable to PDF and CSV.
  - Exchange rates come from the European Central Bank, cached on the host.
  - A weekly reminder to import your statements (Monday 09:00 by default, adjustable).
  - The full Finance tab on the phone, with a quick way to log a cash expense.
  - Personal chats: the assistant can answer questions about your finances, read-only, in a chat only you see,
    and only on a local model. It can also suggest categories for new transactions.
- **Notifications on the phone:** a bell and a notifications screen in the phone app (while the app is open).
- **Weekly automations:** schedules can run on chosen weekdays at a set time.
- **The timer's Agents section** shows which tasks your assistants are working on, live.
- PDF Studio: sections have a kind (front matter, chapter, back matter), and only chapters are numbered.

### Changed

- **Macs with Apple Silicon only:** Intel Macs are no longer built. 1.0.6 is the last Intel release, and it doesn't
  offer itself an update.
- The timer pill shows your time on the task today, not the task's all-time total.
- On very wide screens, file lists keep their details beside the names.

### Fixed

- "Show in folder" and Open work for shared files, instead of erroring.
- Files refuses names that differ only by case.
- Calendar: ending a future series, deleting a series with edited occurrences, and the month grid's days from the
  neighbouring months.
- Desktop: a window whose page hangs still closes, and Cmd+Q saves open edits first.
- Local mode repairs your project memberships even when the background service isn't running.

### Security

- The host refuses to fetch addresses inside your own network for anything a model or a member can supply.
  Calendar feeds and mailboxes that the owner adds keep their local reach.
- Mailbox tests and Gmail sign-in are limited to the mailbox's own user.
- Keys, tokens and passwords are kept out of logs and error messages.
- Cloud-model agent runs (pi) run in a sandbox that can't read your data or the rest of the disk.
- Approving an assistant's proposal re-checks that it's still within the chat's project.
- Dependency updates for the security advisories that had a non-breaking fix.

## [1.0.6] - 2026-11-04

- fix(tasks): review fixes for the unload save
- fix(tasks): save open edits when the window reloads or closes
- fix(tasks): clearing a task's cost, deadline or area saves
- fix(tasks): close the gaps the review found in the save on close
- fix(tasks): save the open task's edits when you switch projects
- fix(comments): review fixes for the composer and the tag picker's Create task
- fix(tasks): keep task edits when you leave the editor without saving
- fix(projects): the owner repair leaves personal containers alone
- fix(atlas): show a dash, not 0 B, for a this-device file's unknown size
- feat(comments): create a task from the update's tag picker
- feat(comments): a bigger comment field that grows, resizes and previews beside the text
- fix(comments): say "Open {project}'s Comments" instead of "Open the board"
- fix(atlas): Atlas > Files lists files stored only on this device
- ci(release): sign the .dmg before notarising it, and replace it by release id
- fix(projects): the owner is a member of local-mode projects, so Assignees lists them
- ci(release): notarise the Mac downloads once Apple's secrets exist
- fix(desktop): "---" stays three hyphens instead of turning into a long dash
- docs(changelog): 1.0.5 notes for users

## [1.0.5] - 2026-11-03

- The first release after a clean-up of the public repository; the earlier 1.0.x downloads were withdrawn. Apps from
  1.0.2 on update to this release by themselves; a 1.0.1 install needs this one installed once.
- A tab in its own folder now registers itself, and the server compiles optional tabs in when their files exist
  (`docs/dev/TAB_SPEC.md`).

## [1.0.4] - 2026-11-03

- fix(ops): a stalled update shows only its own part of launchd's log
- docs(glossary): series and occurrence
- feat(calendar): one day of a repeating event at a time, week numbers, a Repeating view
- docs(host): --client-builds, GitHub-channel devices, and a stuck update
- feat(updates): 'Update the server' card; installers under an advanced disclosure
- fix(ops): update.sh writes its status first; install.sh --client-builds
- feat(server): the host update status says why an update didn't start
- feat(events): skipped days and one-off copies on a repeating event

## [1.0.3] - 2026-11-03

- fix(shell): the top bar's clock no longer shifts the bar every second
- fix(release): ad-hoc sign the Mac app; say how to open it on first launch

## [1.0.2] - 2026-11-03

- fix(updates): a GitHub build never falls back to the host, and the switch stops a pending download
- docs(updates): ADR 0008, GitHub downloads update from GitHub Releases
- ci(release): signed updater bundles, latest.json, and publish once every build is up
- feat(updates): an update channel per build; GitHub builds update from GitHub Releases
- ci: the release builds Android and skips iOS; a flaky quiz test pinned to one connection
- ci: the Linux test job passes, and names failing tests on the run page

## [1.0.1] - 2026-11-03

- fix(ai): a calm "not set up" without the knowledge engine, and real Settings names
- feat(ui): line icons on the Atlas, Assistant and Bin sub-tabs and the pin menus
- docs: Node 20.19 or later (Vite 7); SyncView's hint names no machine
- docs(user): the user guide and the FAQ, with screenshots
- docs: a fork-ready AGENTS.md, CONTRIBUTING and a security policy
- docs(dev): BUILDING and TESTING; GILT reads as a public style guide
- docs(dev): rewrite TAB_SPEC to match the code, and add a Hello tab tutorial
- fix(scripts): the QA seed's sample task says 'connection', not 'tailnet'
- docs: client build versions follow 1.0; the desktop crate describes itself
- feat(scripts): a portable QA host (scripts/qa-host.sh <port>)
- ci: run on pushes to main and PRs once; build-clients always explains a bad version
- docs(changelog): a Keep a Changelog file with 1.0.0 and the earlier tags
- ci: check pushes and PRs; move the Intel Mac release off macos-13
- docs(map): list every doc in the tree
- docs(readme): rewrite the README for 1.0
- docs(host): fill reviewer gaps in the env reference and the systemd unit
- docs(design): drop owner voice and private roadmap labels
- docs(host): make self-hosting generic for macOS and Linux

## [1.0.0] - 2026-11-03

The first public release. Ganban is now open source under the AGPL-3.0.

### Added

- **Gilt**, a new look for every screen: deco headings over clean text, gold corners, line icons on tabs instead
  of emoji, a resizable sidebar that folds into an icon rail, a top bar that never overflows and a resizable side
  pane. Every theme is drawn in it, on the desktop, in the browser and on the phone.
- **Share links** ([ADR 0006](docs/design/adr/0006-share-links-go-public-through-a-separate-door.md)): share task
  files, project files or any mix of them with someone who has no account. Links go out through a separate,
  download-only door, so the host itself stays private.
- **Apps update from their host** ([ADR 0007](docs/design/adr/0007-clients-update-from-the-host.md)): each host
  update builds, signs and publishes the desktop app and the Android app. The desktop app updates itself in the
  background and asks you to restart. The phone downloads the new APK and hands it to Android's installer.
  Settings → Updates shows the versions, and the host's owner can start a host update from the app.
- **Files:** one file browser for Project → Files and a task's Files tab, with folders, rename and move. Task
  attachments keep their folder path, and big uploads stream with a progress bar, a queue and cancel. Files stay
  out of the AI overview unless someone includes them.
- **Events:** attach files to an event, mark it as past by hand, copy, paste and duplicate events, select several
  with checkboxes, a vertical agenda, and real repeats.
- **Timer:** one timer shared across windows, with a dropdown of recent tasks.
- **Navigation:** back and forward, "Open in Project → Tasks", and a top bar that blends into the macOS title bar.
- **Tabs:** pin tabs to the top bar.
- **Task visibility** ([ADR 0002](docs/design/adr/0002-task-visibility.md)): choose who can see a task, from areas
  down to single tasks. The host enforces it everywhere: commands, search, files, reactions and the assistant.
- **Home:** "Assigned to you" follows the project filter and filters by status. Updates fold away on Home and on
  Project → Home.
- **Host tools:** `ops/install.sh` and `ops/update.sh` keep a self-hosted Ganban server running and update it
  safely: they check, back up, swap in the new build and roll back if it is unhealthy. See
  [Self-hosting](docs/host/SELF_HOSTING.md).
- A `LICENSE` file (AGPL-3.0), this changelog and continuous integration on GitHub Actions.

### Changed

- **One command table** ([ADR 0001](docs/design/adr/0001-one-command-table.md)): every command the apps send lives in
  one table on the host, with its access rule next to it. The desktop app runs the same table in-process. A command
  without an access rule is denied.
- The host logs every upload: who sent it, where it went and how it ended.
- Faster screens: the clock and the scroll bars update without redrawing the app, and the phone app's layout no
  longer relies on a slow CSS selector.
- Atlas indexing and the AI overview use ragrat, which is optional and coming later. Without it Ganban works
  fully, and those screens say "not set up".
- Versions: the app, the host and the crates are all 1.0.0. Host-built apps are numbered `1.0.<commit count>`, so
  they stay newer than every earlier `0.5.<count>` build.

## [0.6.0] - 2026-06-10

### Added

- Desktop file sync: a local copy of a project's files.
- A Members tab per project, with access, presence and time per member.
- A per-project assistant personality, and a conversations list on Project → Home.
- Select several calendar events and delete them at once.

### Fixed

- Closed several access gaps: owner-only project creation and event and contact changes, members' events scoped to
  their projects, and no leaks of contacts or other users' settings.

## [0.5.0] - 2026-06-08

### Added

- The phone app reaches parity with the desktop: home dashboards, project files, reports, linking tasks and events,
  and area editing.
- A tabbed AI Assistant on the desktop and the phone: chats, indexing and models.

### Fixed

- Android release builds are signed for sideloading.
- Closed authorization gaps in public chats.

## [0.1.1] - 2026-06-08

### Added

- The host finds new app builds in a folder and offers them, each with a QR code you can turn on or off.
- A settings window with a tree of sections, and a default storage quota.

### Fixed

- The GIF picker, the settings window's size and profile card contrast.
- The QR scanner can be cancelled.

## [0.1.0] - 2026-06-08

The first tagged release.

### Added

- Accounts, roles and members, with every request checked on the host.
- Pair a device with an invite link or a QR code, and use Ganban from a browser.
- Shared project files with storage quotas.
- Profiles with avatars and contact cards.
- Images and GIFs in comments and descriptions.
- The host offers the right desktop download for each OS, and shares the Android app with a QR code.

[Unreleased]: https://github.com/PeterK0/Ganban/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/PeterK0/Ganban/compare/v0.6.0...v1.0.0
[0.6.0]: https://github.com/PeterK0/Ganban/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/PeterK0/Ganban/compare/v0.1.1...v0.5.0
[0.1.1]: https://github.com/PeterK0/Ganban/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/PeterK0/Ganban/releases/tag/v0.1.0
