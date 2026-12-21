/**
 * Record ids, without the database in the way.
 *
 * Every id posify stores, links to or passes between modules is a 24-character
 * hex string. On PostgreSQL that string is the primary key (`varchar(24)`, see
 * docs/POSTGRESQL_MIGRATION.md §4.3 and D9), the same shape the ids had before
 * the move, so old links and stored references keep working. Code checks and
 * makes ids through these two helpers only.
 */

const ID_PATTERN = /^[0-9a-f]{24}$/i;

/**
 * True for a 24-character hex string, in either case; false for everything
 * else, including padded strings, the empty string and anything that is not a
 * string. An id arrives here as a string.
 */
export function isValidId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

/**
 * 12 bytes, written as 24 lower-case hex characters:
 * - 4 bytes: the creation time in seconds, so a later id sorts after an
 *   earlier one (lists break ties by id and expect that order);
 * - 5 bytes: random, drawn once per process, so two servers never collide;
 * - 3 bytes: a counter, starting at a random value, so ids made in the same
 *   second by the same process stay unique and in order.
 * This is the layout the ids had before the move to PostgreSQL. It uses
 * `crypto.getRandomValues`, which Node and every browser have, so client code
 * may import this module.
 */
const PROCESS_RANDOM = randomHex(5);
let counter = Number.parseInt(randomHex(3), 16);

function randomHex(bytes: number): string {
  const values = globalThis.crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(values, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A new, unique id: 24 lower-case hex characters, oldest first when sorted. */
export function newId(): string {
  const seconds = Math.floor(Date.now() / 1000) % 2 ** 32;
  counter = (counter + 1) % 0x1000000;
  return seconds.toString(16).padStart(8, "0") + PROCESS_RANDOM + counter.toString(16).padStart(6, "0");
}
