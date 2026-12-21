/**
 * The branch a new staff account starts at when nobody picked one (G1 of the
 * branch scope audit, 2026-10-18): the creator's default branch, never
 * "every branch". Every branch is a switch someone turns on on purpose.
 *
 * - A creator who works at every branch: the business's default branch.
 * - A creator limited to some branches: their only one, else the default
 *   branch when they work there, else the first of theirs.
 *
 * `branches` are the active ones, default first (`listLocations` order).
 * Null only when there is no branch to give. Client-safe: the staff form
 * ticks the same branch the server falls back to.
 */
export function defaultBranchFor(
  creatorLocationIds: readonly string[] | null,
  branches: ReadonlyArray<{ id: string; isDefault: boolean }>,
): string | null {
  const mine = creatorLocationIds === null ? branches : branches.filter((branch) => creatorLocationIds.includes(branch.id));
  if (mine.length === 0) return null;
  return (mine.find((branch) => branch.isDefault) ?? mine[0])!.id;
}
