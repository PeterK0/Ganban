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
everywhere. The labels sit beside what they name, never on another label or another button, and a row of buttons or
tabs keeps its labels on one line. A task's description has a label too: it puts the cursor in the description,
ready to type.

The window has panes: the sidebar, the content and the task or event open beside a list. **Ctrl+W** then **h** goes
to the pane on the left, **Ctrl+W l** to the one on the right and **Ctrl+W w** to the next, round; the pane you're in
has a thin gold edge, **f** labels it and **j k d u** scroll it. These work from a field too, so you can leave the
task you're typing in. **e** shows or hides the task or event pane and **Ctrl+W c** closes it; both save what you
changed first. In a browser Ctrl+W closes the tab, so these work in the desktop app, or after you give them another
key. A leap or a go-to key closes an open menu or popover, as a click elsewhere would.

The same switch turns on a few single keys: **g** then a letter goes somewhere (**g h** Home, **g p** Projects),
**j** and **k** scroll, **/** searches, **n** makes a new task, **t** starts or stops the timer on the open task,
and **?** lists them all. With a task open beside a list, **Shift+J** opens the next task of that list and
**Shift+K** the one before, as a click on its row would (with none open, the first or last in view). **s** then a
letter sets the open task's status and saves it: **s t** To Do, **s p** In Progress, **s d** Done, **s b** Blocked.
None of them acts while you type in a field; **Esc** leaves the field first. **⌘/Ctrl+Enter** saves the open task or
event, and posts a comment you're writing. Every single key can be changed in the same place, and the setting is
kept per device; the list there has a search box (a shortcut's name or its key).

### Vim keys in text fields

If your fingers know vim, turn on **Vim keys in text fields** in the same place (it has its own switch, off by
default). Then every multi-line field, such as a task's or an event's description, a comment, a note or the chat
and assistant boxes, works like Neovim. A field starts in Insert mode, so clicking or leaping in and typing works
as always. **Esc** gives Normal mode and **Esc** again leaves the field. A small **NORMAL**, **INSERT** or
**VISUAL** mark sits in the field's corner, and in Normal mode the cursor is a gold block. One-line boxes (titles,
the search, numbers, dates) stay plain.

Supported: the modes (**i a I A o O**, **v**, **V**); moves (**h j k l**, **w b e**, **W B E**, **0 ^ $**, **gg G**,
**f t F T** with **;** and **,**, **{ }**, **%**, **Ctrl+d** and **Ctrl+u**) with counts (**3w**, **5j**); **d c y**
and **gu gU g~** (case) with a move or a text object (**iw aw**, quotes, brackets and back-ticks, **ip ap**);
**dd cc yy D C Y x r s ~ J p P**; **>>** and **<<** (a Markdown list item's indent); **u** and **Ctrl+r**; **.**,
which repeats the last change with its typed text; and **/** to search in the field (with **n N** and **\***; a
capital letter makes it match case). A yank also goes to the clipboard where the browser allows it. In Normal mode
Enter moves down a line: it never posts a comment. With the single keys on, **Ctrl+w** still moves between panes.
Not yet: macros, marks, named registers, block Visual and the **:** line.

## Where to find settings

Everything configurable lives in **Settings** (the gear): your profile, the AI
(engines, models, personalities, loadouts, tools), sharing & devices, and this
documentation. Start with **Settings → AI** if you want to shape the assistant.
