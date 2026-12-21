/**
 * CG-47 (D-500): a tab's courses as the till, the kitchen display and the printed ticket say them. Settings → Restaurant
 * lists the business's courses in order (1 is the first): a built-in key (`starter`, `main`, `dessert`), said in the
 * screen's language, or the business's own word, said as written. Pure: the screens pass their translator.
 */

/** A course's words: a built-in key's translation, else the business's own name, else "Course N". */
export function courseWord(name: string | null | undefined, course: number, translate: (key: string) => string | null, fallback?: (course: number) => string): string {
  if (name) return translate(name) ?? name;
  return fallback ? fallback(course) : `Course ${course}`;
}

/**
 * The items a send that holds the later courses takes (the server's rule, tab-lines.ts `linesOfSend`): the first course
 * among the items given, with the items in no course; all of them when none has a course.
 */
export function firstCourseSend<T extends { course?: number | null }>(lines: readonly T[]): T[] {
  const coursed = lines.map((line) => line.course).filter((course): course is number => typeof course === "number");
  if (coursed.length === 0) return [...lines];
  const first = Math.min(...coursed);
  return lines.filter((line) => line.course === null || line.course === undefined || line.course === first);
}

/** The courses among the items, in order, each once. */
export function coursesAmong<T extends { course?: number | null }>(lines: readonly T[]): number[] {
  return [...new Set(lines.map((line) => line.course).filter((course): course is number => typeof course === "number"))].sort((a, b) => a - b);
}

/** A ticket's or a tab's lines grouped by course (no course first), each group in the lines' order. */
export function byCourse<T extends { course?: number | null }>(lines: readonly T[]): Array<{ course: number | null; lines: T[] }> {
  const groups = new Map<number | null, T[]>();
  for (const line of lines) {
    const course = typeof line.course === "number" ? line.course : null;
    groups.set(course, [...(groups.get(course) ?? []), line]);
  }
  return [...groups.entries()].sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : a - b)).map(([course, items]) => ({ course, lines: items }));
}
