#!/usr/bin/env node
/**
 * `src-map/SOURCE.json` — where every copied file came from.
 *
 * Posify is built from main-app (naziullah135/storify, branch version-3.1)
 * one module at a time: a file is copied out of main-app's git history, never
 * its working tree, de-vendored at copy time, and its origin recorded here as
 * `{ path, from: "storify@<sha>:<path>", sha256 }` — `sha256` is the hash of
 * the ORIGINAL at that commit, so the record says what was copied even after
 * the copy has been edited.
 *
 *   pnpm source:record <main-app-sha> <path>…       record copies already in the tree
 *   pnpm source:verify                              information only (see below)
 *   node scripts/source-map.mjs copy <sha> <path>…  copy from main-app AND record
 *
 * A `<path>` is `src` (copied to the same path) or `src=dest` (re-homed, e.g.
 * `components/admin/x.tsx=components/x.tsx`).
 *
 * main-app is found through POSIFY_SOURCE_REPO, or as a sibling folder named
 * `Storify-main-app` of this repo or of a parent of it (a linked worktree sits
 * two levels down). `verify` reports, per record, whether the copy is still
 * verbatim or has been modified (expected: de-vendoring), and whether the
 * recorded source hash still matches main-app's history (a mismatch means the
 * sha or path in the record is wrong). It fails only when a recorded path no
 * longer exists in this tree: a stale record.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAP = path.join(ROOT, "src-map", "SOURCE.json");
const SOURCE_NAME = "storify";
const SIBLING = "Storify-main-app";

function sourceRepo() {
  const fromEnv = process.env.POSIFY_SOURCE_REPO;
  if (fromEnv) {
    if (!existsSync(path.join(fromEnv, ".git"))) {
      throw new Error(`POSIFY_SOURCE_REPO is not a git repository: ${fromEnv}`);
    }
    return fromEnv;
  }
  let dir = ROOT;
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = path.join(path.dirname(dir), SIBLING);
    if (existsSync(path.join(candidate, ".git"))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function gitShow(repo, sha, file) {
  return execFileSync("git", ["-C", repo, "show", `${sha}:${file}`], {
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function load() {
  if (!existsSync(MAP)) return [];
  const parsed = JSON.parse(readFileSync(MAP, "utf8"));
  if (!Array.isArray(parsed)) throw new Error(`${MAP} must hold a JSON array`);
  return parsed;
}

function save(entries) {
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  mkdirSync(path.dirname(MAP), { recursive: true });
  writeFileSync(MAP, `${JSON.stringify(entries, null, 2)}\n`);
}

function parseSpec(spec) {
  const at = spec.indexOf("=");
  const src = at === -1 ? spec : spec.slice(0, at);
  const dest = at === -1 ? spec : spec.slice(at + 1);
  if (!src || !dest) throw new Error(`Bad path spec: ${spec}`);
  return { src: src.replace(/^\.\//, ""), dest: dest.replace(/^\.\//, "") };
}

/** `storify@<sha>:<path>` → { sha, src }, or null. */
export function parseFrom(from) {
  const match = /^([a-z0-9-]+)@([0-9a-f]{7,40}):(.+)$/.exec(from ?? "");
  if (!match || match[1] !== SOURCE_NAME) return null;
  return { sha: match[2], src: match[3] };
}

function record(sha, specs, { copy }) {
  if (!/^[0-9a-f]{7,40}$/.test(sha ?? "")) {
    throw new Error(`Expected a main-app commit sha first, got "${sha ?? ""}"`);
  }
  if (specs.length === 0) throw new Error("Give at least one path to record.");
  const repo = sourceRepo();
  if (!repo) {
    throw new Error(
      `main-app not found: set POSIFY_SOURCE_REPO or clone it as a sibling folder named ${SIBLING}.`,
    );
  }
  const entries = load();
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  for (const spec of specs) {
    const { src, dest } = parseSpec(spec);
    const original = gitShow(repo, sha, src);
    const target = path.join(ROOT, dest);
    if (copy) {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, original);
    } else if (!existsSync(target)) {
      throw new Error(`${dest} is not in this tree — copy it first, then record it.`);
    }
    const entry = { path: dest, from: `${SOURCE_NAME}@${sha}:${src}`, sha256: sha256(original) };
    byPath.set(dest, entry);
    const verbatim = sha256(readFileSync(target)) === entry.sha256;
    console.log(`${copy ? "copied " : "recorded "}${dest}${verbatim ? "" : "  (modified)"}`);
  }
  save([...byPath.values()]);
  console.log(`${specs.length} file(s) ${copy ? "copied and " : ""}recorded in src-map/SOURCE.json.`);
}

function verify() {
  const entries = load();
  const repo = sourceRepo();
  if (!repo) console.log(`main-app not found (POSIFY_SOURCE_REPO or sibling ${SIBLING}): source hashes not re-checked.`);
  let verbatim = 0;
  let modified = 0;
  const stale = [];
  const wrongSource = [];
  for (const entry of entries) {
    const target = path.join(ROOT, entry.path);
    if (!existsSync(target)) {
      stale.push(entry.path);
      continue;
    }
    const copyHash = sha256(readFileSync(target));
    if (copyHash === entry.sha256) verbatim += 1;
    else modified += 1;
    const from = parseFrom(entry.from);
    if (!from) {
      wrongSource.push(`${entry.path}: unreadable from "${entry.from}"`);
      continue;
    }
    if (repo) {
      try {
        if (sha256(gitShow(repo, from.sha, from.src)) !== entry.sha256) {
          wrongSource.push(`${entry.path}: ${entry.from} does not hash to the recorded sha256`);
        }
      } catch {
        wrongSource.push(`${entry.path}: ${entry.from} is not in main-app's history`);
      }
    }
  }
  console.log(
    `source:verify — ${entries.length} recorded copies: ${verbatim} verbatim, ${modified} modified since copy (de-vendored).`,
  );
  for (const line of wrongSource) console.log(`  record mismatch: ${line}`);
  if (stale.length > 0) {
    console.error(`  ${stale.length} recorded path(s) no longer exist — remove them from src-map/SOURCE.json:`);
    for (const file of stale) console.error(`    ${file}`);
    process.exitCode = 1;
  }
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "record":
      return record(rest[0], rest.slice(1), { copy: false });
    case "copy":
      return record(rest[0], rest.slice(1), { copy: true });
    case "verify":
      return verify();
    default:
      console.error(
        "usage: source-map.mjs record <sha> <src[=dest]>… | copy <sha> <src[=dest]>… | verify",
      );
      process.exitCode = 1;
  }
}

if (import.meta.url === new URL(`file://${process.argv[1]}`).href || process.argv[1]?.endsWith("source-map.mjs")) {
  try {
    main();
  } catch (error) {
    console.error(`source-map: ${error.message}`);
    process.exitCode = 1;
  }
}
