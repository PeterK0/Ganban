# Welcome to Ganban

Ganban is a local-first workspace — **projects, tasks, events, files, and an AI
assistant** — that runs on *your* machine (or a machine you host) and syncs to
your devices and teammates over your private network. Nothing lives on someone
else's cloud unless you put it there.

## The shape of things

- **Projects** hold your work: tasks, an area breakdown, events, comments, and
  files. Pin the ones you live in.
- **Events** are your calendar — month / week / day / agenda views, with imported
  calendars and reminders.
- **Atlas** is shared reference knowledge that any project can draw on.
- **The Assistant** is your AI: chat grounded in a project's own tasks, files, and
  notes — and, when you allow it, the web.
- **Contacts, Reports, Bin** are what they sound like.

## The assistant, in one breath

Each project can have its own **personality** (a model + a voice). Turn on
**Tools** (the 🔧 toggle) and the assistant can *look things up* — your tasks,
your files, the corpus, and any web tools you've set up — and *propose* changes
(create a task, draft an email) that **you approve** before anything happens.
Nothing the assistant does is silent: reads are shown, writes wait for you.

→ See **AI: tools, connectors & loadouts** for how to give a personality new
abilities (like reading a web page) without writing any code.

## Hosting & sharing (the short version)

One machine is the **host** — it runs the database and the AI engines. Other
devices and teammates connect to it over **Tailscale** (your private network).
You can also run the same thing headless on an always-on box (e.g. a Mac mini /
Studio) so the assistant is there even when your laptop is closed.

## Working from the keyboard

Turn on **Settings → Keyboard** and Ganban works without the mouse. Press **f** (the leader key) and every button,
tab, row and field in view gets a small two-letter label, named after it where it can be: **TA** for Tasks, **HO**
for Home. Type the label and that thing is pressed, opened or gets the cursor, as a click would. Esc, or a letter
that matches nothing, puts the labels away. With a dialog or a task or event open beside a list, **f** labels only
what's inside it, so the labels stay few; press **f f** for the whole window. In short: **f** here, **f f**
everywhere. The labels sit beside what they name, never on another label or another button.

The same switch turns on a few single keys: **g** then a letter goes somewhere (**g h** Home, **g p** Projects),
**j** and **k** scroll, **/** searches, **n** makes a new task, **t** starts or stops the timer on the open task,
and **?** lists them all. With a task open beside a list, **Shift+J** opens the next task of that list and
**Shift+K** the one before, as a click on its row would (with none open, the first or last in view). **s** then a
letter sets the open task's status and saves it: **s t** To Do, **s p** In Progress, **s d** Done, **s b** Blocked.
None of them acts while you type in a field; **Esc** leaves the field first. **⌘/Ctrl+Enter** saves the open task or
event, and posts a comment you're writing. Every single key can be changed in the same place, and the setting is
kept per device.

## Where to find settings

Everything configurable lives in **Settings** (the gear): your profile, the AI
(engines, models, personalities, loadouts, tools), sharing & devices, and this
documentation. Start with **Settings → AI** if you want to shape the assistant.
