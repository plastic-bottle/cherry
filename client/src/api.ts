import { req } from "../../core/client/api.ts";
import type { JobInfo } from "../../core/shared/types.ts";
import type { AppStatus, CourseChoice, CustomItem, Doc, ExamProposal, Guide, GuideInfo, Library, PublicSettings, Settings, SyncReport, TodoData, TokenStatus, ItemFields, WebsiteInfo, InstructedInfo } from "../../shared/types.ts";

const d = (id: string) => `/api/docs/${encodeURIComponent(id)}`;

export const api = {
  status: () => req<AppStatus>("GET", "/api/status"),
  saveSettings: (patch: Partial<Settings>) => req<PublicSettings>("PUT", "/api/settings", patch),

  testCanvas: () => req<{ ok: boolean; message: string; token: TokenStatus | null }>("POST", "/api/canvas/test"),
  courses: () => req<CourseChoice[]>("GET", "/api/canvas/courses"),
  sync: () => req<JobInfo>("POST", "/api/sync"),
  lastSync: () => req<SyncReport | null>("GET", "/api/sync/last"),
  openSyncFolder: () => req<{ ok: boolean }>("POST", "/api/sync-folder/open"),

  library: () => req<Library>("GET", "/api/library"),
  /** Changes when a sync downloads the document again, so an open view loads the new copy. */
  docUrl: (doc: Pick<Doc, "id" | "updatedAt" | "size">) => `${d(doc.id)}/content?v=${doc.updatedAt ?? 0}-${doc.size}`,
  docText: (id: string) => req<string>("GET", `${d(id)}/text`),
  openDoc: (id: string, reveal = false) => req<{ ok: boolean }>("POST", `${d(id)}/open`, { reveal }),

  todo: () => req<TodoData>("GET", "/api/todo"),
  /** Hides or shows an item, or marks it done or not; null goes back to what the rules and Canvas say. */
  setTodo: (id: string, patch: { hidden?: boolean | null; done?: boolean | null; link?: string; unlink?: string; edit?: Partial<ItemFields> | null }) => req<TodoData>("PATCH", `/api/todo/${encodeURIComponent(id)}`, patch),
  addTodo: (item: Omit<CustomItem, "id">) => req<TodoData>("POST", "/api/todo/custom", item),
  deleteTodo: (id: string) => req<TodoData>("DELETE", `/api/todo/custom/${encodeURIComponent(id)}`),
  findExams: (courseIds?: number[]) => req<JobInfo>("POST", "/api/exams/find", { courseIds }),
  /** Has the AI look for files that go with to-do items the rules found none for. */
  findLinks: () => req<JobInfo>("POST", "/api/links/find"),
  setProposal: (id: string, status: ExamProposal["status"]) => req<TodoData>("PATCH", `/api/exams/${encodeURIComponent(id)}`, { status }),

  guide: (id: string) => req<Guide>("GET", `/api/guides/${encodeURIComponent(id)}`),
  startGuide: (body: { docIds: string[]; instructions: string; asks: string[]; title?: string }) => req<GuideInfo>("POST", "/api/guides", body),
  renameGuide: (id: string, title: string) => req<{ ok: boolean }>("PATCH", `/api/guides/${encodeURIComponent(id)}`, { title }),
  deleteGuide: (id: string) => req<{ ok: boolean }>("DELETE", `/api/guides/${encodeURIComponent(id)}`),
  archiveGuide: (id: string, archived: boolean) => req<{ ok: boolean }>("POST", `/api/guides/${encodeURIComponent(id)}/archive`, { archived }),
  pauseGuide: (id: string) => req<{ ok: boolean }>("POST", `/api/guides/${encodeURIComponent(id)}/pause`),
  resumeGuide: (id: string) => req<GuideInfo>("POST", `/api/guides/${encodeURIComponent(id)}/resume`),
  finishGuide: (id: string) => req<{ ok: boolean }>("POST", `/api/guides/${encodeURIComponent(id)}/finish`),
  /** Checks a done guide again against its sources, as when it was written. */
  recheckGuide: (id: string) => req<GuideInfo>("POST", `/api/guides/${encodeURIComponent(id)}/recheck`),

  jobs: () => req<JobInfo[]>("GET", "/api/jobs"),

  websites: () => req<WebsiteInfo[]>("GET", "/api/websites"),
  /** Adds a course website and reads it right away; its course is a Canvas course, or a name of its own. */
  addWebsite: (body: { url: string; courseId: number | null; courseName: string }) => req<WebsiteInfo>("POST", "/api/websites", body),
  removeWebsite: (id: string) => req<WebsiteInfo[]>("DELETE", `/api/websites/${encodeURIComponent(id)}`),
  /** Has the AI read websites without a feed whose pages changed. */
  readWebsites: () => req<JobInfo>("POST", "/api/websites/read"),
  /** Each course with instructions for the AI, and how following them went. */
  instructions: () => req<InstructedInfo[]>("GET", "/api/instructions"),
  /** Has the AI follow every course's instructions again now. */
  runInstructions: () => req<JobInfo>("POST", "/api/instructions/run"),
};
