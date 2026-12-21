#!/usr/bin/env node
/**
 * The locale files against the code: which English keys nothing uses, and
 * which keys the code names that `locales/en.json` does not hold.
 *
 *   node scripts/i18n/unused-keys.mjs            # report
 *   node scripts/i18n/unused-keys.mjs --remove   # and delete the unused keys from all 18 files
 *   node scripts/i18n/unused-keys.mjs --json
 *
 * A key counts as used when the code (app, components, config, hooks, lib,
 * providers, stores) names it:
 * - as a whole string anywhere ("a.b.c" in a `t()`, a `tSafe()`, a label
 *   table, a config object);
 * - through a translator made for a namespace (`useTranslations("a.b")` then
 *   `t("c")`), which prune.mjs's collector resolves: also one made in a
 *   `const [t, rows] = await Promise.all([getTranslations(…), …])`, one a hook
 *   of the tree hands back (`const { t } = useNightWords()`), and a local
 *   `const t = (key) => tSafe(`a.b.${key}`)`;
 * - under a prefix built at runtime: `` `a.b.${x}` `` or `"a.b." + x`, anywhere;
 * - anywhere under a namespace whose translator is called with a variable
 *   (`useTranslations("a.b")` then `t(status)`);
 * - by a comment next to a key built some other way:
 *   `// i18n-keys: a.b.c, a.b.d` or `// i18n-prefix: a.b.` (also prune.mjs's).
 *
 * A key the code names is either a translator's argument (`t("a.b")`,
 * `tSafe("a.b", "English")`, under its namespace) or a key kept in a table
 * for later (`labelKey: "a.b"`, `descKey`, `titleKey`, …).
 *
 * A key the code names that en.json lacks is the mismatch that hides: the
 * English fallback reads fine in English, and every other language shows
 * English (or the raw key) on that spot. Both lists fail `pnpm check:i18n`.
 *
 * `--remove` deletes in place: the files keep their order, indentation and
 * line endings; a group left empty goes with its last key.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flattenMessages } from "./messages.mjs";
import { collectKeysFromSource, collectTranslatorHooks } from "./prune.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOCALES_DIR = path.join(ROOT, "locales");
const SCAN_DIRS = ["app", "components", "config", "hooks", "lib", "providers", "stores"];
/** `labelKey: "a.b.c"` and its kin: a key in a table, read by a translator elsewhere. */
const KEY_PROPERTY =
  /\b(\w*(?:label|title|desc|description|hint|message|placeholder|text|name|help|heading|tooltip)Key)\s*:\s*["'`]([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+)["'`]/gi;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function* sourceFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      yield* sourceFiles(file);
    } else if (/\.(ts|tsx|mjs|js)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      yield file;
    }
  }
}

/** The English keys, which of them the code uses, and the keys it names that en.json lacks. */
export function keyUsage(root = ROOT, { enFile = path.join(root, "locales", "en.json") } = {}) {
  const en = flattenMessages(JSON.parse(readFileSync(enFile, "utf8")));
  const keys = Object.keys(en);
  const known = new Set(keys);
  const namespaces = new Set(keys.map((key) => key.split(".")[0]));
  const used = new Set();
  const prefixes = new Set();
  const missing = [];
  const files = [];
  for (const dir of SCAN_DIRS) {
    for (const file of sourceFiles(path.join(root, dir))) {
      files.push({ rel: path.relative(root, file).split(path.sep).join("/"), source: readFileSync(file, "utf8") });
    }
  }
  const hooks = collectTranslatorHooks(files.map(({ source }) => source));
  for (const { rel, source } of files) {
    for (const match of source.matchAll(/["'`]([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+)["'`]/g)) {
      if (known.has(match[1])) used.add(match[1]);
    }
    const found = collectKeysFromSource(source, hooks);
    for (const candidates of found.keys) {
      const list = Array.isArray(candidates) ? candidates : [candidates];
      const hits = list.filter((key) => known.has(key));
      for (const key of hits) used.add(key);
      if (hits.length === 0) missing.push({ key: list.join(" | "), file: rel });
    }
    // A key kept in a table for a translator to read later (`labelKey: "a.b"`,
    // `descKey`, `titleKey`, …): named, though no t() call shows it.
    for (const match of source.matchAll(KEY_PROPERTY)) {
      const key = match[2];
      if (!namespaces.has(key.split(".")[0])) continue;
      if (known.has(key)) used.add(key);
      else missing.push({ key, file: rel });
    }
    for (const prefix of found.prefixes) prefixes.add(prefix);
    // A translator made for a namespace and called with anything but a literal
    // (`useTranslations("sales.status")` … `t(status)`) may read any key of it.
    for (const [name, translated] of found.translators) {
      const callee = escapeRegExp(name);
      const dynamicCall = new RegExp(`(?<![\\w$.])${callee}(?:\\.(?:rich|raw|markup|has))?\\(\\s*(?![\\s"'\`)])`);
      // Each branch of a conditional argument (`t(isBalance ? "takePart" : "takeDeposit")`)
      // is a key the code names: the dynamic call above hid four till keys that no locale
      // held, and the till showed them raw (Q1). A template literal's own `${x ? "a" : "b"}`
      // is not one: the key is the text around it, which the template's prefix covers.
      const conditionalCall = new RegExp(`(?<![\\w$.])${callee}(?:\\.(?:rich|raw|markup))?\\(([^()]*?(?:\\?|\\|\\|)[^()]*?)[,)]`, "g");
      for (const namespace of translated) {
        if (!namespace) continue;
        if (dynamicCall.test(source)) prefixes.add(`${namespace}.`);
        for (const call of source.matchAll(conditionalCall)) {
          if (call[1].trimStart().startsWith("`")) continue;
          for (const branch of call[1].matchAll(/(?:\?\??|:|\|\|)\s*["']([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)["']/g)) {
            const key = `${namespace}.${branch[1]}`;
            if (known.has(key)) used.add(key);
            else missing.push({ key, file: rel });
          }
        }
      }
    }
    for (const match of source.matchAll(/`([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.)\$\{/g)) prefixes.add(match[1]);
    for (const match of source.matchAll(/["']([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.)["']\s*\+/g)) prefixes.add(match[1]);
  }
  for (const prefix of prefixes) for (const key of keys) if (key.startsWith(prefix)) used.add(key);
  const unused = keys.filter((key) => !used.has(key));
  return { total: keys.length, used: used.size, unused, missing };
}

/** Delete `keys` from a nested message tree in place; drop groups left empty. */
export function removeKeys(tree, keys) {
  let removed = 0;
  for (const key of keys) {
    const parts = key.split(".");
    const trail = [];
    let node = tree;
    for (const part of parts.slice(0, -1)) {
      if (!node || typeof node !== "object") break;
      trail.push([node, part]);
      node = node[part];
    }
    const last = parts.at(-1);
    if (node && typeof node === "object" && typeof node[last] === "string") {
      delete node[last];
      removed += 1;
      for (let index = trail.length - 1; index >= 0; index -= 1) {
        const [parent, part] = trail[index];
        if (parent[part] && typeof parent[part] === "object" && Object.keys(parent[part]).length === 0) delete parent[part];
        else break;
      }
    }
  }
  return removed;
}

function main() {
  const args = process.argv.slice(2);
  const usage = keyUsage();
  if (args.includes("--json")) {
    console.log(JSON.stringify(usage, null, 2));
    return;
  }
  console.log(`i18n: ${usage.total} English keys, ${usage.used} used, ${usage.unused.length} unused, ${usage.missing.length} named in the code but missing from en.json`);
  for (const key of usage.unused) console.log(`  unused  ${key}`);
  for (const entry of usage.missing) console.log(`  missing ${entry.key}  (${entry.file})`);
  if (!args.includes("--remove") || usage.unused.length === 0) return;
  for (const file of readdirSync(LOCALES_DIR).filter((name) => name.endsWith(".json"))) {
    const full = path.join(LOCALES_DIR, file);
    const text = readFileSync(full, "utf8");
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const tree = JSON.parse(text);
    const removed = removeKeys(tree, usage.unused);
    writeFileSync(full, `${JSON.stringify(tree, null, 2)}\n`.replace(/\n/g, eol));
    console.log(`  ${file}: ${removed} removed`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
