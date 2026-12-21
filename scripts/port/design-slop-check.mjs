#!/usr/bin/env node
/**
 * The port's design check (the author's design rules D-78 to D-91).
 *
 *   node scripts/port/design-slop-check.mjs        pnpm check:slop
 *
 * Counts, in the folders the port creates, what the rules ban outright. There
 * is no baseline: the folders are new, so the count must be zero.
 *
 *   gradient  D-79  linear/radial/conic gradients, bg-gradient-*, gradient text
 *   blur      D-80  backdrop blur and frosted panels (a dialog scrim lives in the kit, not here)
 *   emoji     D-81  emoji and pictographs in code or copy
 *   sparkle   D-81  sparkle, wand and "magic" icons
 *   loop      D-88  looping pulse, bounce, ping, shimmer or float (a loading skeleton may pulse)
 *   filler    D-84  Unlock, Seamless, Effortless, Elevate, Supercharge, All-in-one, "Welcome back", lorem ipsum
 *   shout     D-84  an exclamation mark in a string shown to people (fragments only)
 *
 * THE SLOT: Posmic is adding these same kinds to tooling/design/design-check.mjs (branch
 * s12-design-check-slop, not merged at the pinned sha). When that lands on a pinned
 * commit, copy it with scripts/port/copy-from-posmic.mjs, point `pnpm check:slop` at
 * it, keep the kind names above, and delete this file. Until then this is the port's
 * check, and tests/port-guards.test.ts runs it, so `pnpm test` fails on a slip.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Folders and files the port creates (repo-relative). Code is scanned whole; fragments only for copy. */
export const SLOP_FREE_DIRS = ["components/restaurant", "components/pos/till", "components/pos/restaurant", "lib/restaurant", "docs/port-v1.1/i18n"];

const CODE_EXT = /\.(tsx|ts|css|json)$/;
const FILLER = /\b(unlock(?:ed|ing)?|seamless(?:ly)?|effortless(?:ly)?|elevate[sd]?|supercharge[sd]?|all-in-one|welcome back|lorem ipsum)\b/i;

const KINDS = {
  gradient: [/(?<![\w-])(?:bg|text)-(?:gradient|linear|radial|conic)-/, /(?:linear|radial|conic)-gradient\(/, /(?<![\w-])(?:from|via|to)-\[/, /(?<![\w-])bg-clip-text\b/],
  blur: [/(?<![\w-])backdrop-(?:blur|filter)/, /backdrop-filter\s*:/i],
  emoji: [/[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2728}\u{2B50}\u{2B55}\u{2705}\u{274C}\u{2753}\u{2757}\u{FE0F}]/u],
  sparkle: [/icons\/i\/(?:sparkle|sparkles|wand|magic-wand|stars?)\b/, /\bIcon(?:Sparkles?|Wand|MagicWand)\b/],
  loop: [/(?<![\w-])animate-(?:bounce|ping|float|shimmer)\b/, /(?<![\w-])animate-pulse\b/, /animation-iteration-count\s*:\s*infinite/, /\binfinite\b(?=[^\n]*animat)|animat[^\n]*\binfinite\b/i],
  filler: [FILLER],
};

/** A skeleton may pulse; nothing else loops. */
const LOOP_ALLOWED = /skeleton/i;

/**
 * @param {string} text file content
 * @param {{ file?: string, copy?: boolean }} [options] `copy`: the text is UI copy (a locale fragment), so `!` counts too
 * @returns {{ kind: string, line: number }[]}
 */
export function findSlop(text, { file = "", copy = false } = {}) {
  const hits = [];
  text.split(/\r?\n/).forEach((lineText, index) => {
    for (const [kind, patterns] of Object.entries(KINDS)) {
      if (kind === "loop" && LOOP_ALLOWED.test(file) && /animate-pulse/.test(lineText)) continue;
      if (patterns.some((pattern) => pattern.test(lineText))) hits.push({ kind, line: index + 1 });
    }
    if (copy && /"(?:en|[a-z]{2})"\s*:\s*"[^"]*!/.test(lineText)) hits.push({ kind: "shout", line: index + 1 });
  });
  return hits;
}

/**
 * @param {string} root repo root
 * @param {string[]} dirs repo-relative folders; one that does not exist yet holds nothing
 * @returns {{ file: string, kind: string, line: number }[]}
 */
export function scanSlop(root = ROOT, dirs = SLOP_FREE_DIRS) {
  const hits = [];
  const visit = (relative) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") visit(child);
      } else if (entry.isFile() && CODE_EXT.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        const copy = child.startsWith("docs/port-v1.1/i18n/");
        for (const hit of findSlop(readFileSync(path.join(root, child), "utf8"), { file: child, copy })) hits.push({ file: child, ...hit });
      }
    }
  };
  for (const dir of dirs) {
    if (existsSync(path.join(root, dir))) visit(dir);
  }
  return hits;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hits = scanSlop();
  if (hits.length === 0) {
    console.log(`design-slop-check: clean (${SLOP_FREE_DIRS.join(", ")}).`);
  } else {
    for (const hit of hits) console.error(`${hit.file}:${hit.line}  ${hit.kind}  (D:\\design-bank\\RULES.md D-78 to D-91)`);
    console.error(`design-slop-check: ${hits.length} hit(s).`);
    process.exitCode = 1;
  }
}
