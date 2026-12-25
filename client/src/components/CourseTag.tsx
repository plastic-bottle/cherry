import type { CSSProperties } from "react";
import { COURSE_HUES } from "../../../shared/docs.ts";

/** Sets --course to the course's color, for .course-dot and .course-tag inside. */
export const courseStyle = (color: number): CSSProperties => ({ ["--course-h" as string]: String(COURSE_HUES[color % COURSE_HUES.length]) });

/** A course's code with its color dot. */
export function CourseTag({ code, color, title }: { code: string; color: number; title?: string }) {
  return (
    <span className="course-tag" style={courseStyle(color)} title={title}>
      <span className="course-dot" />
      {code}
    </span>
  );
}
