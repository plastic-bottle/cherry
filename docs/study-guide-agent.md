# The study guide agent

A study guide is written by a chain of Claude Code conversations, each started fresh with its own
system prompt and tools, billed to the user's Anthropic API key:

1. If there's too much to read in one conversation, notes are taken on the documents in batches.
2. A writer reads the documents (or the notes), outlines the guide, and writes it a section at a time.
3. Proofreading passes run until one finds nothing to fix, at most three. In each pass, a proofreader
   fixes the guide against the same material, then a checker reviews each of its changes.

The guide is readable from the moment it's written; proofreading updates it in place. Writing a guide
can be paused and resumed: what's finished is saved as it comes (section 8).

```mermaid
flowchart TD
  D["Study guide dialog"] -->|"POST /api/guides"| S["startGuide: prepare documents, plan batches"]
  S --> B{"More than one batch?"}
  B -->|yes| N["Notes on each batch (four at a time)"]
  B -->|no| W
  N --> W["Writer: outline, then one section at a time"]
  W --> P["Draft saved and shown"]
  P --> R["Proofreader: edit_study_guide, finish_review"]
  R -->|"no edits"| F["Done"]
  R -->|"edits"| C["Checker: edit_study_guide, finish_check"]
  C -->|"pass 1 or 2"| R
  C -->|"pass 3"| F
```

Code: [server/ai/guide.ts](../server/ai/guide.ts) runs the stages,
[server/ai/guideCheck.ts](../server/ai/guideCheck.ts) checks rendering and applies edits,
[server/ai/agentKit.ts](../server/ai/agentKit.ts) prepares documents, and
[core/server/claudeCode.ts](../core/server/claudeCode.ts) runs one conversation.

## The conversations

| | Notes | Writer | Proofreader | Checker |
|---|---|---|---|---|
| When | More than one batch | Always | Each pass | Each pass that made edits |
| Reads | Its batch, whole | All documents, or the notes | The documents, or the notes | Only the pages a change cites, or the notes |
| Tools | `submit_notes` | `outline_study_guide`, `write_section` | `edit_study_guide`, `finish_review` | `edit_study_guide`, `finish_check` |
| Ends when | Notes of 100+ characters are accepted | The outline's last section is written | `finish_review` is accepted | `finish_check` is accepted |
| Turn budget | 20 + 6 per document (or page range) in its batch | 80 + 8 per document; 100 from notes | 30 + 8 per document; 50 from notes | 15 + 4 per document (20 from notes) + 3 per change, at most 80 |

Every conversation can also open files with Claude Code's **Read** tool, confined to the sync folder
and the run's working folder.

## 1. Starting a guide

**The dialog** ([GuideDialog.tsx](../client/src/components/GuideDialog.tsx)) chooses the documents:
those ticked in the library, or everything posted in a date range in chosen courses. The list can be
narrowed by kind (lecture, problem set, solutions…), by name, and ordered by module, date or name.
Each document can be previewed. Instructions come from five quick asks (`GUIDE_ASKS` in
[shared/types.ts](../shared/types.ts): diagrams, intuition, worked examples, practice problems,
concise) plus free text, and the title is optional. **Write it again**, on a failed or cancelled
guide, reopens the dialog with that guide's documents, instructions and title.

**The route** (`POST /api/guides` in [server/index.ts](../server/index.ts)) checks the ids, keeps the
instructions and asks in settings for next time, caps the instructions at 4,000 characters, and
calls `startGuide`.

**`startGuide`**:
- removes duplicate ids and keeps at most 60 documents;
- gives the guide an id (the date plus six hex digits) and a default title ("Study guide: " and the
  course names);
- joins the asks' text and the free text into the instructions, and records the model;
- saves the guide as `running` and starts its job under the key `guide:<id>`.

## 2. Preparing the documents

`prepareDocs` ([agentKit.ts](../server/ai/agentKit.ts)) makes each document readable:

| Document | What the AI reads |
|---|---|
| PDF, image, text file | The synced file itself |
| Word, PowerPoint, course page | Its text, extracted into the run's working folder |
| Not synced, or another type | Nothing: it's listed to the writer as a problem |

If nothing is readable, the request fails with a 400.

The working folder is `data/scratch/guide-<id>`. It's removed when the job ends, with retries because
Windows keeps it locked while Claude Code exits. Leftover folders are removed when the server starts.

Each document is listed to the AI with:
- its number and name (the title its module gives it, if any, followed by the file name);
- its form ("PDF, 24 pages", "slides, as text");
- its size, course and places in the course;
- its absolute path.

## 3. Reading in batches

One conversation reads at most **30 pages and 12 MB** (`readingBatches`). Past that, Claude Code drops
the oldest pages to stay under the API's request limit, and the AI reads them again and again. One
24-document guide used up its whole turn budget that way.

How pages are counted:
- **PDFs:** by counting their page objects. A PDF with no count is reckoned at one page per 150 KB.
- **Images:** one page each.
- **Text** (including the text taken from Word, PowerPoint and course pages): zero pages and zero
  bytes, since it takes little room.

A PDF longer than 30 pages is split into 30-page ranges. Claude Code can only read page ranges when
Poppler's `pdftoppm` is installed (`pdfPageRangesWork`). Without it, the PDF is read whole.

With one batch, the writer reads the documents itself. With more than one, each batch gets a notes
conversation (`takeNotes`, four at a time). Its prompt asks for complete, faithful notes, with page
references and the course's notation, written for someone who won't see the documents. The job's
progress bar counts the batches done. Each batch's notes are headed with the documents
(and pages) they cover, then passed to the writer and the proofreading conversations.

## 4. The writer

The writer's prompt (`SYSTEM`) asks it to read everything, then write one guide organized by topic in
the order the course builds it up. With notes, "read everything" is replaced by "work from the notes,
opening a document only to check a detail".

**Content rules:**
- Say what the material says, faithfully. Background it assumes may be added, marked as such.
- Cite sources in parentheses, e.g. (Lecture 5 slides, p. 12).
- Define every variable and symbol before using it, in each worked example, practice problem and
  answer too.
- Point out what looks wrong in the material with a "Note:" line, rather than silently fixing it.
- The student's instructions come first.

**Format rules** (`FORMAT`, shared by the writer, proofreader and checker):
- **Structure:** a level-1 title and overview, then `##` and `###` sections.
- **Math:** standard LaTeX for KaTeX, with no macros.
- **Diagrams:** Mermaid for structure and processes; inline SVG for figures Mermaid can't draw (at
  most 640 wide, white background, text at least 12px, no scripts).
- **Color:** a fixed palette: three colors for text and lines, and four fills that print as
  different grays. Color is never the only cue, and its meaning is stated.
- **Tables and folded answers:** tables where they help compare things; `<details>` for answers the
  student should try first.
- **Numbered results:** stated before they're referred to, keeping the course's numbers, each in a
  paragraph or list item that opens with its name in bold (or a bold title with the name in the sources
  after it), with a list or displayed formula that belongs to it right after. That's how the app links a
  reference ("Thm 21") to its statement (`core/shared/statementRefs.ts`). Another document's number the
  guide doesn't state goes in quotes, so it isn't linked.
- **Raw HTML:** only `<svg>`, `<details>`, `<summary>`, `<br>`, `<sub>`, `<sup>`, and `<span>` for
  color.

The writer's opening message lists the documents, any that can't be read, the notes, and the
instructions.

**Writing in steps.** The guide is written in steps, each saved as it comes (`writerTools`), so a
pause loses at most the section under way:
1. `outline_study_guide(title, overview, sections)`: the title, the paragraph under it, and the main
   (`##`) sections in order, each with a line on what it covers. It's accepted once. Titles are cut to
   200 characters.
2. `write_section(markdown)`, once per section, in the outline's order. Each must start with its `##`
   heading line and be at least 100 characters. A section written with more than one `##` heading
   counts as that many.

The writer is done when every section in the outline is written. The guide is then put together
(`assembleGuide`): the title as a level-1 heading, the overview, then the sections. Either tool turns
away a script, an event handler or a `javascript:` link. The job's progress bar counts the sections
written.

**A writer stopped partway** (by a pause, a failure or the app closing) leaves its outline and
sections. On resume, a new writer gets them, marked as written, and only `write_section`. Its prompt
(`CONTINUE_STEPS`) asks it to write the rest in the outline's order, in the same style and notation,
without repeating anything.

## 5. The draft

As soon as the writer's guide is accepted, it's saved with `draft: true` and the job sends a
`partial` event. The open guide reloads and shows the guide as written, under a bar saying it's being
proofread. The bar shows the current step and has two buttons:
- **Pause** (section 8);
- **Stop proofreading**, which cancels the job and keeps the guide as it is.

## 6. Proofreading

`proofreadUntilClean` runs up to `MAX_PASSES` (3) passes on a shared `Draft`: the guide's text, plus
the edits made in the current pass.

Each pass:
1. **Proofread** in a new conversation. If it made no edits, the guide is clean and proofreading
   ends. A pass that reports fixes but made no edits counts as clean.
2. **Check** the pass's edits in another new conversation.
3. If this was the third pass, record that the cap was reached (`capped`).

From the second pass on, the proofreader is told what earlier passes fixed, and what the checker
corrected. It's asked to leave those alone unless the material clearly shows one is wrong, so passes
don't undo each other.

If a pass fails or is cancelled, the reason is recorded (`stopped`) and the guide keeps every change
made so far. Proofreading never fails a guide.

Where proofreading got to (`ReviewState`) is the passes finished, plus the pass under way: its edits
so far, and what it fixed once its proofread finished. Proofreading can go on from there after a
pause:
- **The proofread had finished:** the pass goes straight to its check.
- **It hadn't:** the pass is proofread again. The edits made before the pause stay in the guide, and
  the check covers them along with the new ones.

The steps can be swapped out, which is how the tests drive the loop without Claude.

### The proofreader

Its prompt (`REVIEW_SYSTEM`) asks it to read all the material, then check the whole guide:
- facts, definitions, theorems with their exact conditions, formulas and notation;
- every worked example, solution and answer, worked through again;
- that source references name the right document and page;
- that every variable is defined before it's used;
- that the student's instructions were followed;
- that the math typesets and the diagrams parse;
- that the wording isn't misleading or unclear.

It's told to change as little as each fix needs, without rewriting, restyling or reorganizing.

**Opening message, in order:**
1. The material: the documents, any notes, and the instructions.
2. Earlier passes' fixes, in `<earlier_passes>`.
3. What doesn't render now, in `<does_not_render>`.
4. The guide, in `<study_guide>`.

It finishes with `finish_review(fixes)`, one line per fix.

### The checker

The proofreader's edits are new text that nothing has checked. The checker (`CHECK_SYSTEM`) is given
the material, the proofreader's summary, and each change as `<change n>`:
- `<before>`: the text it replaced;
- `<after>`: the new text;
- `<in_the_guide_now>`: the paragraph the change is in now, when the new text occurs there once.

For each change, the checker keeps it if it's right, puts the old text back if it made the guide
wrong or no better, and corrects it if it was wrong both before and after. It's told to change nothing
else. It opens the documents only as far as each check needs: the pages a change cites, a few at a
time. It finishes with `finish_check(corrections)`, one line per change it put back or corrected.

### Editing and render checks

**`edit_study_guide`** is shared by the proofreader and the checker. It takes a list of find-and-replace
edits (`applyEdits`):
- Each `find` must occur exactly once in the guide as it stands after the edits before it.
- If any edit can't be made, none is, and the AI is told why.
- Edits that would add a script, an event handler or a `javascript:` link are refused.
- After each accepted call, the AI is told anything that still doesn't render.

**`guideProblems`** finds what won't show as meant. It parses the guide with the same parser the app
renders with ([shared/guideMarkdown.ts](../shared/guideMarkdown.ts)), then:
- typesets each formula with KaTeX;
- parses each Mermaid diagram (with DOMPurify stubbed, since it needs a browser);
- counts opening and closing `<details>`, `<summary>` and `<svg>` tags.

**The finishing gate:** `finish_review` and `finish_check` are refused once while anything still
doesn't render. They're accepted the second time.

The fix and correction lists are trimmed to 100 lines.

## 7. Finishing

**When proofreading ends**, the guide is saved as `done`, with:
- the final text, with the draft flag cleared;
- the review: each pass's fixes, edit count and corrections, plus `capped` or `stopped`;
- the token use of every conversation, added up, and the time from start to end;
- the stages (`stages`): taking notes, writing, and each pass's proofread and check, in order. Each
  has its time from start to end, its conversations' times added up (notes run four at a time), how
  much of that went to writing out what they submit, and its output tokens.

The progress (section 8) is dropped.

**If the notes or the writer fail**, the guide is saved as `failed` with the reason, keeping its
progress. **If they're cancelled**, it's saved as `cancelled` without it. Either way it keeps the
token use, time and stages so far.

**Deleting a running guide** cancels its job first.

## 8. Pausing and resuming

**What's saved** (`progress` in the guide's file), as it's finished:
- each batch's notes, under the heading of the batch they cover, and the number of batches;
- the writer's outline and each section as it's written (section 4), then the guide as written, as
  the draft (section 5);
- each proofreading edit, made to the draft, and where proofreading got to (section 6).

**Pausing** (`pauseGuide`, the **Pause** button) stops the job's conversations now. The conversations
under way are lost; everything finished is kept. The guide is saved as `paused`, with its token use,
time and stages so far. A stage cut short is marked `cut`.

**Resuming** (`resumeGuide`, the **Resume** button) prepares the documents again and starts a new job,
which goes on from the progress:
- **Notes:** batches are worked out again, and only those whose heading has no notes are taken.
- **Writing:** skipped when there's a draft. Otherwise it goes on from the next section to write.
- **Proofreading:** goes on from where it got to.

The new job's figures are added to the earlier ones. The time doesn't count the pause.

A guide that **failed** keeps its progress too, so it can be resumed as well. **Write it again**
starts over.

**A paused guide that was written** is shown as written, under a bar saying proofreading is paused,
with **Resume** and **Stop proofreading** (`finishGuide`). Stopping makes it `done` as it is, its
review ending with "you stopped it".

**When the server starts** (`markInterruptedGuides`), each guide left `running` is paused. A guide cut
off by the app closing goes on from its last saved progress.

## 9. Running one conversation

`runAgent` ([core/server/claudeCode.ts](../core/server/claudeCode.ts)) runs Claude Code through the
Claude Agent SDK.

**Isolation.** None of the user's Claude Code settings, CLAUDE.md files, plugins or MCP servers are
loaded. Sessions aren't saved. The working folder is the run's own. Built-in tools are off, except
**Read**: a `PreToolUse` hook denies any path outside the allowed folders. Permission prompts are
off (`dontAsk`).

**Tools.** The app's tools are served by an in-process MCP server, `course_desk`. Each call's input
is validated with zod before the tool runs.

**PDF reading.** The system prompt tells the AI how to read PDFs on this machine:
- **With `pdftoppm`:** PDFs over 10 pages in ranges of up to 20 pages.
- **Without it:** each PDF whole. A PDF too long to read whole is skipped and named.

**The user's API key only:**
- Claude Code gets the key from Settings (or `ANTHROPIC_API_KEY`), and a settings folder of its own, so
  the user's own Claude Code and its sign-in are never used.
- Other ways of reaching Claude (Bedrock, Vertex AI and so on) are removed from its environment.
- A session that reports using anything but the key is stopped.
- What a run costs is estimated from its tokens as it goes (`core/shared/pricing.ts`).

**Model and effort** come from Settings (default Claude Opus 5.5, high effort).

**How a run ends:**
- **Finished:** when the tool's acceptance makes `finished()` true.
- **Nudged:** if the AI ends its turn without finishing, it gets a nudge up to twice ("Please
  finish: …"). After that, the run stops.
- **Stopped with a reason:** the turn budget running out, a refused key, a billing error, a rate limit,
  a model the key can't use, or a Claude Code failure all stop the run as `AgentStopped` with
  the reason.
- **Cancelled:** a cancelled job stops the run as `AgentStopped` with `cancelled` set.

**Progress reported:**
- the AI's text and thinking, as notes;
- each Read, as "Reading <file>, pages …";
- while the AI writes a tool call, the lines written so far (`writingStatus`), every 1.5 seconds;
- API retries;
- token use as the run streams, with the final count taken from the result;
- the time spent writing out the input of the app's tools (`writingMs`): from the start of each such
  tool call in the stream to its end.

## 10. Jobs and the live view

**Jobs** ([core/server/jobs.ts](../core/server/jobs.ts)):
- At most one job runs per key.
- Events (`status`, `note`, `progress`, `stats`, `partial`, `done`, `failed`, `cancelled`) are kept and
  streamed over Server-Sent Events. A client that connects late gets them all again.
- Cancelling aborts the job's signal, which every conversation in it listens to.
- Finished jobs are kept for ten minutes.

`jobHooks` turns a conversation's reports into job events. Each conversation reports its token use in
its own slot, so the job's total adds up conversations running at the same time.

**The client** ([client/src/lib/jobs.ts](../client/src/lib/jobs.ts),
[App.tsx](../client/src/App.tsx)) follows each job's events. When a guide's job ends, its view and the
library reload.

**`GuideView`** ([GuideView.tsx](../client/src/components/GuideView.tsx)) reloads the guide when its job
ends or sends `partial`, and shows it by state:

| State | Shown |
|---|---|
| Writing | The job's progress, with Pause and Cancel, and the sources |
| Draft | The guide, under the proofreading bar |
| Paused | Before it was written: what's kept, **Resume**, delete, and the sources. After: the guide, under a bar with **Resume** and **Stop proofreading** |
| Done | The guide; print, save as web page, copy Markdown, delete; the sources, model, time, tokens, the proofreading note and the time by stage |
| Failed or cancelled | Why, **Write it again** (and **Resume**, when notes were kept), delete, and the sources |

**The proofreading note:**
- **Summary line:** the number of fixes, and whether proofreading hit the cap or didn't finish.
- **Expanded:** each pass's fixes and what checking them changed.

## 11. Rendering and export

The server's render checks and the app's rendering share one parser
([shared/guideMarkdown.ts](../shared/guideMarkdown.ts)). It uses marked, with math extensions and
Mermaid blocks, so the AI is told about exactly what the student would see broken.

In the app ([client/src/lib/markdown.ts](../client/src/lib/markdown.ts)):
1. The HTML is sanitized with DOMPurify. SVG and `<details>` are allowed; `style`, forms and their
   controls, iframes, objects, embeds and `foreignObject` are not.
2. KaTeX output is added after sanitizing.
3. Mermaid diagrams are drawn once the guide is on screen (strict security level). A diagram that
   fails shows its source.
4. Each drawn diagram's labels are checked against their boxes. Mermaid wraps a long label only when
   it measures exactly 200px, which on a zoomed page comes back a hair off. Label widths are
   therefore snapped to whole pixels while measuring. A diagram whose labels still spill out of
   their boxes is drawn again with its labels as SVG text, which Mermaid wraps line by line.

   The server can't check this, since it depends on the reader's zoom and fonts and the server has
   no layout engine. That's why it's checked where the guide is shown.

The guide page zooms with the toolbar or Ctrl+scroll.

**Export** ([guideExport.ts](../client/src/lib/guideExport.ts)):
- **Print or save as PDF:** opens `/?print=<id>`, which prints once the diagrams are drawn.
- **Save as web page:** writes one HTML file with the styles and math fonts inside it, and the
  answers still folded.
- **Copy Markdown.**

Double-clicking the title renames the guide (`PATCH /api/guides/:id`).

## 12. Storage

Each guide is one JSON file, `data/guides/<id>.json`, holding:
- what the library lists: the id, title, date, courses, documents, state, job, error, stats and
  model;
- the instructions and the Markdown;
- the draft flag, the review and the stages;
- until it's done, its progress (section 8), which the library leaves out.

The library lists the guides under **Study guides**.

## 13. Tests

[tests/guide.test.ts](../tests/guide.test.ts) covers:
- splitting documents into batches;
- finding what won't render, parsed the way the app parses it;
- the writer's steps: an outline, then sections in order, a new writer going on where one stopped,
  and the guide put together;
- the all-or-nothing edits;
- the proofreading loop: it repeats until a pass changes nothing, stops at three passes, and keeps
  every change;
- proofreading going on after a pause: a pass whose proofread finished goes straight to its check,
  and one that didn't is proofread again, its check covering the edits from before the pause.

## Limits at a glance

| Limit | Value |
|---|---|
| Documents per guide | 60 |
| Instructions | 4,000 characters |
| Title from the AI, or a rename | 200 characters |
| One conversation's reading | 30 pages, 12 MB |
| Notes conversations at once | 4 |
| Proofreading passes | 3 |
| Nudges per conversation | 2 |
| Finishing while something doesn't render | Refused once |
