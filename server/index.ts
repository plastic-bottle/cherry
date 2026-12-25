import crypto from "node:crypto";
import fs from "node:fs";
import express from "express";
import { BadRequestError, h, localOnly, NotFoundError, param, startApp } from "../core/server/http.ts";
import { activeJob, activeJobs, cancelJob, startJob, streamJobEvents } from "../core/server/jobs.ts";
import { openPath, revealPath } from "../core/server/system.ts";
import type { AppStatus } from "../shared/types.ts";
import { findExamDates } from "./ai/exams.ts";
import { maybeStartFileLinks, startFileLinks } from "./ai/links.ts";
import { maybeStartWebReading, pendingPages, startWebReading } from "./ai/webPages.ts";
import { instructedInfos, maybeStartInstructions, startInstructions } from "./ai/instructions.ts";
import { addWebsite, listWebsites, removeWebsite, updateWebsites } from "./web/websites.ts";
import { archiveGuide, finishGuide, markInterruptedGuides, pauseGuide, recheckGuide, resumeGuide, startGuide } from "./ai/guide.ts";
import { cleanScratch } from "./ai/agentKit.ts";
import { CanvasError } from "./canvas/client.ts";
import { canvasClient, listCourses, runSync } from "./canvas/sync.ts";
import { checkToken, checkTokenIfStale, markTokenAccepted, markTokenRejected, tokenStatus } from "./canvas/token.ts";
import { buildLibrary, docText, findDoc } from "./library.ts";
import { APP_NAME, CLIENT_DIST_DIR } from "./paths.ts";
import { getSettings, MODEL_CHOICES, publicSettings, requireKey, syncDir, updateSettings } from "./settings.ts";
import { deleteGuide, listGuides, readGuide, readLastSync, writeGuide } from "./store.ts";
import { addCustom, deleteCustom, setOverride, setProposalStatus, todoData, validEdit } from "./todo.ts";

const PORT = Number(process.env.PORT ?? 3220);
const app = express();
app.use(localOnly);
app.use(express.json({ limit: "5mb" }));

// ----------------------------------------------------------------------------- status & settings

app.get(
  "/api/status",
  h(async (_req, res) => {
    const s = getSettings();
    // Ask Canvas when the token expires (twice a day at most; briefly, so the app isn't held up).
    if (s.canvasUrl && s.canvasToken) await checkTokenIfStale(canvasClient(s), s.canvasToken);
    const status: AppStatus = {
      settings: publicSettings(),
      models: MODEL_CHOICES,
      lastSync: readLastSync(),
      jobs: activeJobs(),
      token: tokenStatus(getSettings()),
    };
    res.json(status);
  }),
);

app.put(
  "/api/settings",
  h((req, res) => {
    const before = JSON.stringify(getSettings().courseInstructions);
    const next = updateSettings(req.body ?? {});
    // New or changed instructions for a course: follow them now.
    if (JSON.stringify(next.courseInstructions) !== before) {
      try {
        maybeStartInstructions();
      } catch (err) {
        console.error("Could not start following your course instructions:", err);
      }
    }
    res.json(publicSettings(next));
  }),
);

// ----------------------------------------------------------------------------- Canvas

app.post(
  "/api/canvas/test",
  h(async (_req, res) => {
    const s = getSettings();
    try {
      const client = canvasClient(s);
      const me = await client.get<{ name: string }>("/users/self");
      markTokenAccepted(s.canvasToken);
      await checkToken(client, s.canvasToken);
      res.json({ ok: true, message: `Connected as ${me.name}.`, token: tokenStatus(getSettings()) });
    } catch (err) {
      if (err instanceof CanvasError && err.status === 401) markTokenRejected(s.canvasToken);
      res.json({ ok: false, message: (err as Error).message, token: tokenStatus(getSettings()) });
    }
  }),
);

app.get(
  "/api/canvas/courses",
  h(async (_req, res) => {
    const s = getSettings();
    res.json(await listCourses(canvasClient(s), s.courseIds));
  }),
);

app.post(
  "/api/sync",
  h((_req, res) => {
    const s = getSettings();
    canvasClient(s); // fails early when Canvas isn't set up
    res.json(
      startJob("sync", "sync", "Sync", async (job) => {
        let report;
        let failure: unknown = null;
        try {
          report = await runSync(job, s, syncDir(s));
          markTokenAccepted(s.canvasToken);
        } catch (err) {
          // Canvas refusing the token (expired, deleted) gets the app-wide notice, not just a failed sync.
          if (err instanceof CanvasError && err.status === 401) markTokenRejected(s.canvasToken);
          failure = err;
        }
        // Course websites are read whether or not Canvas worked.
        if (!job.signal.aborted) await updateWebsites(job).catch((err) => console.error("Could not read the course websites:", err));
        if (failure) throw failure;
        // New files may go with to-do items, and changed pages may have new deadlines: let the AI
        // look (if that's on and there's anything new).
        for (const [what, start] of [
          ["looking for files", maybeStartFileLinks],
          ["reading websites", maybeStartWebReading],
          ["following your course instructions", maybeStartInstructions],
        ] as const) {
          try {
            start();
          } catch (err) {
            console.error(`Could not start ${what}:`, err);
          }
        }
        return report;
      }),
    );
  }),
);

app.get("/api/sync/last", (_req, res) => {
  res.json(readLastSync());
});

// ----------------------------------------------------------------------------- library & documents

app.get(
  "/api/library",
  h((_req, res) => {
    res.json(buildLibrary());
  }),
);

/** In a course page: a click on a link to one of Cherry's copies opens it in Cherry (Ctrl-click: here). */
const PAGE_LINKS = `document.addEventListener("click", (e) => {
  const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
  const href = (a && a.getAttribute("href")) || "";
  if (!href.startsWith("/api/docs/") || !href.endsWith("/content")) return;
  e.preventDefault();
  parent.postMessage({ type: "open-doc", id: decodeURIComponent(href.slice(10, -8)), here: e.ctrlKey || e.metaKey }, "*");
});
document.addEventListener("wheel", (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  parent.postMessage({ type: "zoom", deltaY: e.deltaY, deltaMode: e.deltaMode }, "*");
}, { passive: false });`;

app.get(
  "/api/docs/:id/content",
  h((req, res) => {
    const { doc, abs } = findDoc(param(req, "id"));
    if (!abs) throw new NotFoundError(`${doc.name} isn't synced.`);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // A course page's links to Cherry's copies open in Cherry: one small script of ours (nothing of the
    // page's own runs) hands their clicks, and Ctrl+scroll for zooming, to the app, which is the page's frame.
    if (doc.kind === "page") {
      const nonce = crypto.randomBytes(16).toString("base64");
      res.setHeader(
        "Content-Security-Policy",
        `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'nonce-${nonce}'; img-src * data:; style-src 'unsafe-inline' *; font-src * data:; media-src *`,
      );
      const html = fs.readFileSync(abs, "utf8");
      const script = `<script nonce="${nonce}">${PAGE_LINKS}</script>`;
      res.type("html").send(/<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${script}</body>`) : html + script);
      return;
    }
    // Course files are the user's own, but never let one run as a page on the app's origin.
    if (doc.type !== "pdf") {
      res.setHeader("Content-Security-Policy", "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src * data:; style-src 'unsafe-inline' *; font-src * data:; media-src *");
    }
    res.sendFile(abs, { headers: doc.kind === "file" && !["pdf", "image", "html", "text", "video", "audio"].includes(doc.type) ? { "Content-Disposition": "attachment" } : {} });
  }),
);

app.get(
  "/api/docs/:id/text",
  h((req, res) => {
    res.type("text/plain").send(docText(param(req, "id")));
  }),
);

app.post(
  "/api/docs/:id/open",
  h((req, res) => {
    const { doc, abs } = findDoc(param(req, "id"));
    if (!abs) throw new NotFoundError(`${doc.name} isn't synced.`);
    if (req.body?.reveal) revealPath(abs);
    else openPath(abs);
    res.json({ ok: true });
  }),
);

app.post(
  "/api/sync-folder/open",
  h((_req, res) => {
    const dir = syncDir();
    fs.mkdirSync(dir, { recursive: true });
    openPath(dir);
    res.json({ ok: true });
  }),
);

// ----------------------------------------------------------------------------- to-do

app.get(
  "/api/todo",
  h((_req, res) => {
    res.json(todoData());
  }),
);

app.patch(
  "/api/todo/:id",
  h((req, res) => {
    const { hidden, done, link, unlink } = req.body ?? {};
    const hasEdit = req.body && "edit" in req.body;
    const ok = (v: unknown) => v === undefined || v === null || typeof v === "boolean";
    if (!ok(hidden) || !ok(done)) throw new BadRequestError("Expected hidden and done as true, false or null.");
    setOverride(param(req, "id"), { hidden, done, link, unlink, ...(hasEdit ? { edit: validEdit(req.body.edit) } : {}) });
    res.json(todoData());
  }),
);

app.post(
  "/api/todo/custom",
  h((req, res) => {
    addCustom(req.body ?? {});
    res.json(todoData());
  }),
);

app.delete(
  "/api/todo/custom/:id",
  h((req, res) => {
    deleteCustom(param(req, "id"));
    res.json(todoData());
  }),
);

app.post(
  "/api/exams/find",
  h((req, res) => {
    const ids = Array.isArray(req.body?.courseIds) ? (req.body.courseIds as unknown[]).filter((x): x is number => Number.isInteger(x)) : undefined;
    requireKey();
    res.json(startJob("exams", "exams", "Finding exam dates", (job) => findExamDates(job, ids)));
  }),
);

// Has the AI look for files that go with to-do items the rules found none for.
app.post(
  "/api/links/find",
  h((_req, res) => {
    requireKey();
    res.json(startFileLinks());
  }),
);

// ----------------------------------------------------------------------------- course websites

// Each course with instructions for the AI, and how following them went; and following them now.
app.get("/api/instructions", (_req, res) => {
  res.json(instructedInfos());
});
app.post(
  "/api/instructions/run",
  h((_req, res) => {
    requireKey();
    res.json(startInstructions(true));
  }),
);

app.get("/api/websites", (_req, res) => {
  res.json(listWebsites());
});

// Adds a website and reads it right away (its feed; or its pages, which the AI then reads).
app.post(
  "/api/websites",
  h(async (req, res) => {
    const info = await addWebsite(req.body ?? {});
    try {
      maybeStartWebReading();
    } catch (err) {
      console.error("Could not start reading the website:", err);
    }
    res.json(info);
  }),
);

app.delete(
  "/api/websites/:id",
  h((req, res) => {
    removeWebsite(param(req, "id"));
    res.json(listWebsites());
  }),
);

// Has the AI read the pages of websites without a feed that changed since it last read them.
app.post(
  "/api/websites/read",
  h((_req, res) => {
    if (!pendingPages().length) throw new BadRequestError("Nothing new to read: no website's pages changed since the AI last read them.");
    requireKey();
    res.json(startWebReading());
  }),
);

app.patch(
  "/api/exams/:id",
  h((req, res) => {
    setProposalStatus(param(req, "id"), req.body?.status);
    res.json(todoData());
  }),
);

// ----------------------------------------------------------------------------- study guides

app.get(
  "/api/guides/:id",
  h((req, res) => {
    res.json(readGuide(param(req, "id")));
  }),
);

app.post(
  "/api/guides",
  h((req, res) => {
    const { docIds, instructions, asks, title } = req.body ?? {};
    if (!Array.isArray(docIds) || docIds.some((d: unknown) => typeof d !== "string")) throw new BadRequestError("Expected the documents' ids.");
    requireKey();
    // Kept for next time.
    updateSettings({ guideNote: typeof instructions === "string" ? instructions : "", guideAsks: Array.isArray(asks) ? asks : [] });
    res.json(
      startGuide({
        docIds,
        instructions: typeof instructions === "string" ? instructions.slice(0, 4000) : "",
        asks: Array.isArray(asks) ? asks.filter((a: unknown): a is string => typeof a === "string") : [],
        title: typeof title === "string" ? title : undefined,
      }),
    );
  }),
);

app.post(
  "/api/guides/:id/pause",
  h((req, res) => {
    res.json({ ok: pauseGuide(param(req, "id")) });
  }),
);

app.post(
  "/api/guides/:id/resume",
  h((req, res) => {
    requireKey();
    res.json(resumeGuide(param(req, "id")));
  }),
);

app.post(
  "/api/guides/:id/recheck",
  h((req, res) => {
    requireKey();
    res.json(recheckGuide(param(req, "id")));
  }),
);

app.post(
  "/api/guides/:id/finish",
  h((req, res) => {
    finishGuide(param(req, "id"));
    res.json({ ok: true });
  }),
);

app.post(
  "/api/guides/:id/archive",
  h((req, res) => {
    if (typeof req.body?.archived !== "boolean") throw new BadRequestError("Expected archived: true or false.");
    archiveGuide(param(req, "id"), req.body.archived);
    res.json({ ok: true });
  }),
);

app.patch(
  "/api/guides/:id",
  h((req, res) => {
    const g = readGuide(param(req, "id"));
    const title = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 200) : "";
    if (!title) throw new BadRequestError("Give the guide a title.");
    writeGuide({ ...g, title });
    res.json({ ok: true });
  }),
);

app.delete(
  "/api/guides/:id",
  h((req, res) => {
    const id = param(req, "id");
    const running = activeJob(`guide:${id}`);
    if (running) cancelJob(running.id);
    deleteGuide(id);
    res.json({ ok: true });
  }),
);

// ----------------------------------------------------------------------------- jobs

app.get("/api/jobs", (_req, res) => {
  res.json(activeJobs());
});

app.get("/api/jobs/:id/events", (req, res) => {
  streamJobEvents(req, res, param(req, "id"));
});

app.post("/api/jobs/:id/cancel", (req, res) => {
  res.json({ ok: cancelJob(param(req, "id")) });
});

markInterruptedGuides(listGuides());
cleanScratch();
startApp(app, { port: PORT, clientDir: CLIENT_DIST_DIR, name: APP_NAME });
