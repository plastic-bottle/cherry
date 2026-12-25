# Cherry

Syncs your Canvas courses to your computer and turns them into something easier to work from:

- **Every file, from every tab**: Files, Modules, Assignments, Pages, the syllabus and announcements,
  downloaded once each into one folder per course, and kept up to date.
- **A to-do list of the deadlines that matter**: problem sets, quizzes and exams, soonest first, without
  lectures, readings and office hours. Work Canvas has a submission for is checked off on its own;
  anything else (Gradescope, paper) waits for your tick, so the list never says you've handed in
  something you haven't.
- **Documents side by side**: open lecture slides in one pane and the problem set in another.
- **Study guides**: pick documents (or everything posted or assigned in a period), add instructions ("diagrams
  wherever possible", "focus on intuition"), and the AI writes a guide.

It runs in your browser at http://localhost:3220. It only reads from Canvas; it never submits or
changes anything there.

## Requirements

- **Node.js 20+**
- **A Canvas access token.** In Canvas, open **Account → Settings**, scroll to **Approved
  integrations**, and press **+ New access token**. (A few schools turn this off; if yours has, the
  button is missing.) You enter it, with your school's Canvas address, in Settings when the app first
  opens. It's stored only in `data/settings.json` and only sent to your Canvas.
- **For the AI features, an [Anthropic API key](https://platform.claude.com/settings/keys)**, entered in Settings
  (or in the `ANTHROPIC_API_KEY` environment variable). Runs are billed per token to your API credits, and
  show their estimated cost. Everything else works without one.

## Running it

```sh
npm install
npm start         # builds the UI, starts the server on http://localhost:3220 and opens it
```

`npm run dev` runs the server with auto-reload and the UI with hot reload on http://localhost:5174.
`npm test` runs the tests; `npm run typecheck` type-checks everything.

**Trying it without Canvas:** `npm run demo` starts a stand-in Canvas with two sample courses
(`scripts/fake-canvas.ts`) and the app connected to it, on http://localhost:3221, with its own data
folder (`data/demo`), so your real settings and files are untouched.

## Using it

- **Sync** (top bar) downloads what's new. Files go to `data/files/<course code>/` (choose another folder
  in Settings): `Files/…` as in the course's Files tab, and files you can only reach some other way under
  `Modules/<module>/`, `Assignments/<assignment>/`, `Pages/…`. Course pages are saved as HTML, with
  their links to course files pointing at your copies. A file that hasn't changed isn't downloaded again.
  Videos and audio, and files over 250 MB, are skipped (Settings). Click the sync status for a report
  of what was downloaded, skipped or failed, per course.
- **Token expiry**: the app asks Canvas when your access token expires (Settings shows the date) and,
  from 14 days before, shows a notice under the top bar until you enter a new token; **Remind me
  tomorrow** hides it for a day. If Canvas refuses the token (expired, or deleted), the notice turns red
  and says syncing has stopped. If Canvas doesn't say when the token expires, enter the date you chose
  when you made it in Settings.
- **The library** (left) lists each course's **Modules** in Canvas's order, its **Files**, and its
  **Pages**. Click a document to open it; **Ctrl+click** (or the button at the right of the row) opens it
  in the other pane. PDFs open in the app's viewer (text can be selected and found with Ctrl+F); Word
  and PowerPoint files show their text, with **Open in app** for the real thing. **Copy path** copies a
  document's full path on your computer, to use it in another program.
- **References to theorems**: in a PDF or a study guide, a reference such as "Thm 21", "Lemma 3.2",
  "Props 12, 13" or "Definition 5" to a statement made earlier in the same document is underlined. Click
  it (or Tab to it and press Enter) to see the statement in a popup by it: in a PDF, cut out of its page
  as printed, with **Go to page N** to go to it; in a guide, as the guide states it (the statement's
  paragraph or list item, with a list or displayed formula right after it, such as Prop 26's
  properties). Escape or a click outside closes it. Matching is by name and number, without AI: a
  reference opens the nearest statement of its name before it ("Theorem 21. …" at the start of a line
  in a PDF; in a guide, a paragraph or list item that opens with the name in bold, or with bold text and
  the name in the sources after it, as in "**Theorem** (Thm 21 on the Prop List; …)"). References to
  other documents ("Proposition 13 from the list"), to something stated only later, in headings or in
  quotes stay plain text. A PDF statement ends where its italic text does (LaTeX theorems), or else at
  the next paragraph, and before a proof or the next heading; it's at most 12 lines.
- **Panes**: drag a tab to another pane, or onto the split button at the right of a tab strip to make a
  new pane (up to four). Drag the line between panes to resize them. Middle-click closes a tab.
- **To-do**: grouped into Overdue, Today, Tomorrow, This week, Next week, Later and No due date. Click an
  item for its description, attachments (open them from there) and what Canvas knows about your
  submission. Tick an item when it's done.
  - **What's filtered out**: assignments that look like lectures or readings and have no points and
    nothing to hand in, ungraded items, and calendar events that aren't deadlines (lectures, sections,
    office hours, review sessions, "released" notices). They're under **Hidden**, with the reason; show
    any that matter. Hide anything else that isn't a real deadline with the eye button.
  - **Submissions**: an item is checked off automatically only when Canvas has a submission with a
    timestamp (or you're excused). A grade alone doesn't count. Work handed in through an external tool
    shows **Check Gradescope** (or the tool's name) until you tick it; paper work shows **On paper**.
  - **Find exam dates** has the AI read the syllabi, calendars, announcements and schedule-like files and
    propose exam dates, each with the quote it came from. **Accept** the right ones; they join the list.
    Nothing is added without your OK. It only runs when you press the button.
  - **Files**: an item shows the files that go with it, and the file button on its row opens the
    item's file in the other pane. Besides files the description links, the app finds a file next to
    the assignment in a module with the same name and number ("Problem Set #6" and
    `1_001_Problem_Set_6__F26_.pdf` in "Week 9"), or named like it anywhere in the course ("Homework 6"
    and `pset6.pdf`); answer keys are marked **Solutions**. Files found this way have a dashed outline
    (hover for why); unlink any that don't belong, or **Link a file…** yourself.
  - **Finding files with the AI**: for open items these rules found nothing for (and exams, for their
    review material: practice exams, study guides, review slides), the AI reads the courses' file
    names, module titles, modules and dates (not the files) and links what clearly belongs; those
    files are tagged **AI**. It runs with **Find files (N)** in the to-do list, or after each sync if you
    turn that on in Settings, and looks at an item again only when it or its course's files change, so a
    sync with nothing new costs nothing.
  - **Add** puts a deadline, quiz, exam or event on the list by hand, with a date or without one (under
    No due date). The trash button on its row deletes it.
  - **Course websites**: deadlines a course posts outside Canvas (1.234's readings and labs on
    py.example.edu, say) join the list. In **Settings → Course websites**, enter the address and its course:
    one of your Canvas courses, or a name of its own ("1.234", which gets its own tag and filter).
    - A website with a **calendar feed** (the link a course gives for adding its deadlines to your
      calendar) is read exactly, without AI. The app finds the feed on the page or on its Calendar or
      Schedule page: for `py.example.edu/fall26` it finds `calendar?ics=1`. Due dates become deadlines,
      titled like "W9 Assignment: Symbolic Algebra"; exams are exams; releases ("W9 Reading Out"), late
      cutoffs and notes are hidden.
    - A website **without one**: when its page or its schedule pages (up to five) changed,
      the AI reads them at low effort and lists the deadlines, each with the words on the page its date
      comes from (shown in the item, tagged as found by the AI). A date whose words aren't on the page
      word for word is sent back, so none is made up. **Read now** in Settings does it, or
      it can run after each sync (also in Settings).
    - Deadlines already past when you add a website are hidden. Each sync reads the websites again; ticks,
      edits and hiding stay with the items. Pages behind a login can't be read.
  - **Instructions for a course**: the list follows the same rules for every course; to change them for
    one, write instructions for the AI in **Settings → Instructions for the AI, by course** ("Also make
    tasks with deadlines for the readings with the dates in their titles"). The AI can add items, take
    items the rules listed off the list, or put back ones they hid. It works from what's on Canvas (module
    and item titles, assignments, the calendar, pages and announcements; not the files' contents), and
    each date it adds must quote the words it comes from, word for word, or it's sent back. Its items are
    marked as made from your instructions, show the words they came from, and link the file they're
    about (a reading's PDF); ones already past when it adds them are hidden. It follows them after each
    sync when the course or the instructions changed, right after you save new instructions, or with
    **Follow them now**. Courses without instructions keep the rules as they are, and ticks, edits and
    hiding still win over the instructions.
  - **Changing an item**: the pencil on its row (or **Edit…** in its details) changes its title, its
    label (Deadline, Quiz, Exam, Event) or its date, say to label a quiz Canvas lists as a plain
    assignment. Your changes are kept over Canvas's, even when Canvas changes the item; the item says
    what you changed and what it was, and **Undo** goes back to Canvas's version.
- **Study guide…** (top bar, or **Select** in the library, then tick documents): choose documents
  ticked in the library, or everything in a period for some courses (the last two weeks and the next one,
  at first): what was posted on Canvas in it, and what the to-do list has for a day in it, such as a
  reading posted at the start of term for a class in the period ("for Nov 30"). Tick ready-made instructions
  or write your own (kept for next time). Narrow the list by kind of material (lectures, problem sets,
  solutions, exams & review, recitations, readings, course info), by name, and order it by module, date
  or name; the guide uses the documents shown and ticked. Kinds come from file names, the titles
  modules give files, and the modules themselves (`shared/docKinds.ts`). The guide opens in a tab while the AI writes it, with its
  progress; it reads every page, so a few lectures take a few minutes. Guides have math, Mermaid
  diagrams and drawn figures, cite their sources, and are listed under **Study guides** in the library.
  **Print or save as PDF** opens a guide on its own page for the browser's print dialog. **Archive**
  moves a finished guide out of the list into **Archived** at its bottom, where it still opens, and
  **Unarchive** puts it back; nothing in the guide changes.
  **Check again** proofreads a finished guide against its sources again, the same way, and says what it fixed.

## How it works

The server (`server/`) talks to the Canvas REST API with your token (`server/canvas/client.ts`: paging
through `Link` headers, retrying when Canvas throttles, at most 8 requests at a time). A sync
(`server/canvas/sync.ts`) reads all courses at once, and each course's assignments (with your submission), assignment groups, modules, Files tab, pages, syllabus,
calendar events and announcements, collects every file any of them links to, and decides one place for
each. What it found is kept per course in `data/state/courses/<id>.json`; the to-do list and the
library are computed from that. The to-do rules are in `shared/todoRules.ts` (tested in
`tests/todoRules.test.ts`).

Course websites (`server/web/websites.ts`) are fetched after Canvas in each sync. Calendar feeds are read
by `shared/ics.ts` (time zones through the system's own time-zone data) and turned into items by
`shared/webItems.ts`; what each website gave is kept in `data/state/websites/<id>.json`, and a page the
AI reads in `<id>.pages.json` (`server/ai/webPages.ts`). Tested in `tests/websites.test.ts`, against a
stand-in course site.

Following a course's instructions (`server/ai/instructions.ts`) builds an outline of the course from its
synced data, has the AI change the course's to-do items through a tool that checks every change, and
keeps the result in `data/state/course-instructions.json`; `shared/instructed.ts` applies it to the
list. Tested in `tests/instructions.test.ts`.

The AI features run Claude Code through the Claude Agent SDK with your API key
(`core/server/claudeCode.ts`), apart from any Claude Code of your own. Claude Code's built-in tools are off except **Read**, which a hook limits
to the documents of the task; Word, PowerPoint and page text is extracted first. The AI submits its
result through a tool that validates it (`server/ai/guide.ts`, `server/ai/exams.ts`). The study guide
agent, conversation by conversation, is described in [docs/study-guide-agent.md](docs/study-guide-agent.md).

## Shared with Iris

Cherry is built like Iris, a LaTeX editor (same stack: Express, React, Vite, TypeScript). What isn't
specific to either app is in `core/`:

| | |
|---|---|
| `core/client/base.css` | Iris's design system: tokens, buttons, menus, tabs, chips, modals, file trees, the PDF viewer, plus one shared `.input` style |
| `core/client/PdfViewer.tsx` | Iris's pdf.js viewer, with a text layer and (optional) references to statements added; its highlights and popovers are kept |
| `core/shared/statementRefs.ts`, `core/client/pdfStatements.ts` | Numbered statements and references to them, matched in a document's text (tested in `tests/statementRefs.test.ts`); in a PDF, where a statement is on its page, drawn on its own |
| `core/client/RichText.tsx`, `hooks.tsx`, `api.ts` | Prose with math, small React hooks, fetch helpers and following a job's events |
| `core/server/claudeCode.ts` | Running an agent through Claude Code: any tools, optional Read access to chosen folders |
| `core/server/jobs.ts`, `http.ts` | Background jobs streamed over Server-Sent Events; Express helpers, and answering only this computer |

The app's own look is only its accent color (reds, at the top of `client/src/styles.css`; Iris's is
blue), set over the shared tokens.

## Settings

| Setting | Default | Notes |
|---|---|---|
| Canvas address, access token | — | **Test connection** checks them |
| Courses to sync | This term's | Past courses can be added |
| Sync folder | `data/files` | |
| Skip videos and audio | On | Recordings stay on Canvas |
| Skip files larger than | 250 MB | |
| Anthropic API key | — | For the AI features. Kept in `data/settings.json`, and only sent to the Anthropic API |
| Model | Claude Opus 5.5 | Opus 5.6 is newer, at the same price; Sonnet 5.5 is quicker and cheaper |
| Effort | High | |
| Course websites | None | Added and removed right away, under Course websites |
| Instructions for the AI, by course | None | Followed after a sync when the course or the instructions changed |
| Have the AI find files after each sync | Off | |
| Have the AI read websites without a feed after each sync | Off | Only when their pages changed |

## Project layout

```
core/              Infrastructure shared with Iris (see above)
server/            Express API
  canvas/          Canvas client, the sync, file and folder names
  ai/              Study guides, finding exam dates
shared/            Types, to-do rules, HTML helpers, used by both sides
client/src/        React UI: library, panes, to-do list, document and guide views, dialogs
scripts/           The stand-in Canvas and the demo
docs/              How the study guide agent works
data/              Your settings, synced files, study guides (git-ignored)
```

## Privacy

The server answers only this computer, and only pages it serves itself: requests addressed to another name, or
sent by another site's page, are refused (`localOnly` in `core/server/http.ts`). When you run the AI, the
course material it reads goes to the Anthropic API. Otherwise the app talks only to your Canvas and to the course
websites you add.

## Limitations

- Submissions made only in an external tool (Gradescope, …) can't be seen unless the tool reports them to
  Canvas; those items wait for your tick.
- Word and PowerPoint files are shown as text in the app (no pictures or layout); open them in their app
  for that. The AI reads the same text, so equations drawn as images in slides are missing for it; PDFs
  don't have this problem.
- Exam dates are found only when the material states them; check each proposal's quote.
- Files the course links to from outside Canvas (Google Drive, Dropbox, Panopto) are listed as links,
  not downloaded.

## License

[MIT](LICENSE).
