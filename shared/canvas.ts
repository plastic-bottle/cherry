// The parts of Canvas API objects the app keeps (https://canvas.instructure.com/doc/api/). The sync
// stores them per course as it got them, trimmed to these fields; the to-do rules and the library
// are computed from them.

export interface CanvasTerm {
  id: number;
  name: string;
  start_at: string | null;
  end_at: string | null;
}

export interface CanvasCourse {
  id: number;
  name: string;
  course_code: string;
  workflow_state?: string;
  term?: CanvasTerm | null;
  start_at?: string | null;
  end_at?: string | null;
  concluded?: boolean;
  syllabus_body?: string | null;
  html_url?: string;
}

export interface CanvasSubmission {
  submitted_at: string | null;
  workflow_state: string | null;
  excused?: boolean | null;
  missing?: boolean;
  late?: boolean;
  score?: number | null;
  grade?: string | null;
  attempt?: number | null;
}

export interface CanvasAssignment {
  id: number;
  name: string;
  description?: string | null;
  due_at: string | null;
  lock_at?: string | null;
  unlock_at?: string | null;
  points_possible?: number | null;
  submission_types: string[];
  html_url: string;
  assignment_group_id?: number;
  is_quiz_assignment?: boolean;
  external_tool_tag_attributes?: { url?: string | null } | null;
  locked_for_user?: boolean;
  submission?: CanvasSubmission | null;
}

export interface CanvasAssignmentGroup {
  id: number;
  name: string;
}

export interface CanvasModuleItem {
  id: number;
  title: string;
  type: string; // File, Page, Discussion, Assignment, Quiz, SubHeader, ExternalUrl, ExternalTool
  indent?: number;
  content_id?: number;
  html_url?: string;
  page_url?: string;
  external_url?: string;
}

export interface CanvasModule {
  id: number;
  name: string;
  position?: number;
  items_count?: number;
  items_url?: string;
  items?: CanvasModuleItem[];
}

export interface CanvasFile {
  id: number;
  display_name: string;
  filename?: string;
  "content-type"?: string;
  url?: string;
  size: number;
  created_at: string | null;
  updated_at: string | null;
  modified_at?: string | null;
  folder_id?: number | null;
  locked_for_user?: boolean;
  hidden_for_user?: boolean;
  mime_class?: string;
}

export interface CanvasFolder {
  id: number;
  name: string;
  full_name: string;
  parent_folder_id?: number | null;
}

export interface CanvasPage {
  page_id?: number;
  url: string;
  title: string;
  created_at?: string | null;
  updated_at: string | null;
  body?: string | null;
  html_url?: string;
  /** Where the sync saved it (as HTML) in the sync folder, with forward slashes. */
  path?: string | null;
}

export interface CanvasEvent {
  id: number | string;
  title: string;
  start_at: string | null;
  end_at?: string | null;
  all_day?: boolean;
  description?: string | null;
  location_name?: string | null;
  html_url?: string;
}

export interface CanvasAnnouncement {
  id: number;
  title: string;
  message?: string | null;
  posted_at: string | null;
  html_url?: string;
  attachments?: Array<{ id: number }>;
}

/** Everything the sync keeps about one course (data/state/courses/<id>.json). */
export interface CourseSnapshot {
  course: CanvasCourse;
  syncedAt: number;
  assignments: CanvasAssignment[];
  groups: CanvasAssignmentGroup[];
  modules: CanvasModule[];
  events: CanvasEvent[];
  announcements: CanvasAnnouncement[];
  pages: CanvasPage[];
  /** Every file the course refers to, keyed by id, with where it appears. */
  files: Record<string, SnapshotFile>;
  /** Whether the course's Files tab could be listed (it's often hidden from students). */
  filesTab: boolean;
}

export interface SnapshotFile {
  id: number;
  name: string;
  contentType: string;
  size: number;
  createdAt: number | null;
  updatedAt: number | null;
  locked: boolean;
  /** Folder path in the course's Files tab ("Lectures/Week 1"), when known. */
  folder: string | null;
  /** Where it appears: "Module: Week 3", "Assignment: Problem Set 2", "Page: Syllabus". */
  places: string[];
  /** Path in the sync folder, with forward slashes, once downloaded (or chosen). */
  path: string | null;
  /** Why it wasn't downloaded. */
  skipped?: string;
  canvasUrl?: string;
}
