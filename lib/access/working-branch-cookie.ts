/**
 * G7 (branch scope audit): the branch a person is working at right now,
 * picked in the header by someone who works at more than one. A preference
 * only, kept in this cookie: it opens the lists at that branch and never
 * widens what anyone may see (lib/access/working-branch.ts checks it against
 * their scope on every read). No cookie, or "all": every branch they work at.
 *
 * Client-safe: the header's switcher writes the cookie the pages read.
 */
export const WORKING_BRANCH_COOKIE = "posify_branch";

/** A year: a preference, not a session. */
export const WORKING_BRANCH_MAX_AGE = 60 * 60 * 24 * 365;
