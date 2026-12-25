import type { LibraryCourse } from "../../../shared/types.ts";

/**
 * Colors for courses that come only from websites ("1.234"), after the Canvas courses' colors, so
 * the to-do list and Settings give each the same one.
 */
export function labelColors(courses: LibraryCourse[], labels: Iterable<string>): Map<string, number> {
  const sorted = [...new Set(labels)].sort((a, b) => a.localeCompare(b));
  return new Map(sorted.map((l, i) => [l, courses.length + i]));
}
