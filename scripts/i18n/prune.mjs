#!/usr/bin/env node
/**
 * Builds the 18 locale files from the keys the copied screens actually use.
 *
 *   node scripts/i18n/prune.mjs [--source <main-app-sha>] [--check]
 *
 * Posify's screens are copied from main-app, whose locale files hold ~10,000
 * keys per language. Shipping them all would carry every marketplace string
 * into this product, so each locale file holds only:
 *
 *   - the keys a `t("…")` in this tree names (collected from app/, components/,
 *     hooks/, lib/, providers/, stores/, config/; a translator made with
 *     `useTranslations("ns")` / `getTranslations("ns")` prefixes its keys;
 *     `t.has`, `t.rich`, `label(key, fallback)` (useFallbackTranslator) and
 *     `messageTemplate(t, key, …)` count too);
 *   - a key written as a template literal (`t(\`a.b.${x}\`)`) keeps every key
 *     under its static prefix — prefer a comment `// i18n-keys: a.b, a.c` (or
 *     `// i18n-prefix: a.b.`) next to a key built at runtime, which keeps
 *     exactly those;
 *   - the whole `common`, `auth`, `install` and `settings` namespaces from
 *     main-app, and the whole `nav` and `notifications` namespaces, which are Posify's own.
 *
 * For every kept key, each locale takes the value already in this tree's
 * file (Posify's own keys and reviewed translations win), else main-app's
 * value for that locale at `--source` (default: the sha recorded most often in
 * src-map/SOURCE.json). A key the source does not know and this tree does not
 * define is reported and fails the run: the session that uses it adds it to
 * `locales/en.json` and the other 17 files first.
 *
 * `--check` writes nothing and fails when a file would change.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flattenMessages, setMessage } from "./messages.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOCALES_DIR = path.join(ROOT, "locales");
const SCAN_DIRS = ["app", "components", "hooks", "lib", "providers", "stores", "config"];
/** Namespaces kept whole, with where their keys come from. */
const WHOLE_NAMESPACES = { common: "source", auth: "source", install: "source", settings: "source", nav: "own", notifications: "own" };

/**
 * Keys a whole namespace carries that belong to the marketplace, by path or
 * by English value. A key a screen names explicitly is kept whatever it says
 * (the residue test then points at the screen).
 */
const RESIDUE_PATTERN = /vendor|marketplace|seller|storefront|wishlist|shopper|multi-?vendor/i;

/**
 * Keys of the whole namespaces that belong to the shop-front and never to a
 * till: carts, online orders, social sign-in, theme templates. Dropped by
 * name because their English says nothing the pattern above catches. A key
 * a screen names explicitly is kept regardless (the first loop below).
 */
const DROPPED_KEYS = new Set([
  "auth.continueWithFacebook",
  "auth.continueWithGoogle",
  "auth.errors.oauthAccountExists",
  "auth.errors.oauthAccountInactive",
  "auth.errors.oauthCancelled",
  "auth.errors.oauthEmailMissing",
  "auth.errors.oauthEmailNotVerified",
  "auth.errors.oauthFailed",
  "auth.errors.oauthSessionExpired",
  "auth.oauthCustomerOnly",
  "auth.oauthRoleConflict",
  "auth.oauthRoleConflictNoEmail",
  "auth.shopAsCustomer",
  "auth.signUp",
  "common.addToCart",
  "common.cart",
  "common.myOrders",
  "common.onlineStore",
  "common.openCart",
  "common.reviews",
  "common.shipping",
  "common.shopNow",
  "install.sampleData",
  "install.warnings.sampleCatalogEmpty",
  "install.warnings.templateFailed",
  "install.warnings.templateSkipped",
]);
const SIBLING = "Storify-main-app";

function sourceRepo() {
  const fromEnv = process.env.POSIFY_SOURCE_REPO;
  if (fromEnv) return fromEnv;
  let dir = ROOT;
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = path.join(path.dirname(dir), SIBLING);
    try {
      if (statSync(path.join(candidate, ".git"))) return candidate;
    } catch {
      // not here
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`main-app not found: set POSIFY_SOURCE_REPO or clone it as a sibling folder named ${SIBLING}.`);
}

/** The sha most of src-map/SOURCE.json was copied from. */
function defaultSourceSha() {
  const records = JSON.parse(readFileSync(path.join(ROOT, "src-map", "SOURCE.json"), "utf8"));
  const counts = new Map();
  for (const record of records) {
    const match = /^[a-z0-9-]+@([0-9a-f]+):/.exec(record.from ?? "");
    if (match) counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
  }
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (!best) throw new Error("src-map/SOURCE.json records nothing yet; pass --source <sha>.");
  return best[0];
}

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir)) {
    const file = path.join(dir, entry);
    const info = statSync(file);
    if (info.isDirectory()) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      yield* sourceFiles(file);
    } else if (/\.(ts|tsx|mjs)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      yield file;
    }
  }
}

/** `useTranslations("a.b")` / `getTranslations({ locale, namespace: "a.b" })`; the namespace group is absent when the call names none. */
const TRANSLATOR_CALL = String.raw`(?:useTranslations|getTranslations)\(\s*(?:\{[^}]*namespace:\s*)?(?:["'\`]([^"'\`]+)["'\`])?`;
const METHODS = String.raw`(?:\.(?:has|rich|raw|markup))?`;
const NAME = String.raw`[A-Za-z_$][\w$]*`;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Index of the character after the string or comment that starts at `index`, or `index` when none starts there. */
function skipQuoted(text, index) {
  const char = text[index];
  if (char === "/" && text[index + 1] === "/") {
    const end = text.indexOf("\n", index);
    return end === -1 ? text.length : end;
  }
  if (char === "/" && text[index + 1] === "*") {
    const end = text.indexOf("*/", index + 2);
    return end === -1 ? text.length : end + 2;
  }
  if (char !== '"' && char !== "'" && char !== "`") return index;
  for (let at = index + 1; at < text.length; at += 1) {
    if (text[at] === "\\") at += 1;
    else if (text[at] === char) return at + 1;
  }
  return text.length;
}

/** The index of the bracket that closes the one at `open`, or -1; strings and comments are skipped. */
function closingBracket(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; ) {
    const after = skipQuoted(text, index);
    if (after !== index) {
      index = after;
      continue;
    }
    const char = text[index];
    if (char === "(" || char === "[" || char === "{") depth += 1;
    else if (char === ")" || char === "]" || char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

/** The comma-separated parts of `text` (the inside of a bracket), splitting only at commas outside any bracket or string. */
function topLevelParts(text) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let index = 0; index < text.length; ) {
    const after = skipQuoted(text, index);
    if (after !== index) {
      index = after;
      continue;
    }
    const char = text[index];
    if (char === "(" || char === "[" || char === "{") depth += 1;
    else if (char === ")" || char === "]" || char === "}") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(text.slice(from, index));
      from = index + 1;
    }
    index += 1;
  }
  parts.push(text.slice(from));
  // A trailing comma ends the list; a comma before another part leaves a hole that keeps its place.
  if (parts.length > 1 && parts.at(-1).trim() === "") parts.pop();
  return parts;
}

/** `{ a, b: c = 1 }` as `[["a", "a"], ["b", "c"]]`: the member and the name it is bound to. */
function destructured(inside) {
  const bound = [];
  for (const part of topLevelParts(inside)) {
    const match = new RegExp(`^\\s*(${NAME})\\s*(?::\\s*(${NAME}))?\\s*(?:=[^]*)?$`).exec(part);
    if (match) bound.push([match[1], match[2] ?? match[1]]);
  }
  return bound;
}

/**
 * The hooks that hand back a translator made for a namespace, from the
 * sources of the whole tree: a screen that calls one names keys under it.
 *
 *   function useRecipeWords() { const t = useTranslations("a.b"); return useCallback((key) => t(key), [t]); }
 *     -> the hook is itself a translator for "a.b" (`const t = useRecipeWords(); t("c")`);
 *   function useNightWords() { const t = useTranslations("a.c"); return { t, dates }; }
 *     -> its member `t` is one for "a.c" (`const { t } = useNightWords()`, or `words.t("d")` after `const words = useNightWords()`).
 *
 * @returns {Map<string, { self: Set<string>, members: Map<string, Set<string>> }>}
 */
export function collectTranslatorHooks(sources) {
  const hooks = new Map();
  const add = (set, namespace) => set.add(namespace);
  for (const source of sources) {
    for (const hook of source.matchAll(new RegExp(String.raw`\bfunction\s+(use[A-Z][\w$]*)\s*\(`, "g"))) {
      const paramsEnd = closingBracket(source, hook.index + hook[0].length - 1);
      const bodyStart = paramsEnd === -1 ? -1 : source.indexOf("{", paramsEnd);
      const bodyEnd = bodyStart === -1 ? -1 : closingBracket(source, bodyStart);
      if (bodyEnd === -1) continue;
      const body = source.slice(bodyStart + 1, bodyEnd);
      for (const made of body.matchAll(new RegExp(String.raw`(?:const|let)\s+(${NAME})\s*=\s*useTranslations\(\s*["'\`]([^"'\`$]+)["'\`]\s*\)`, "g"))) {
        const [, name, namespace] = made;
        const entry = hooks.get(hook[1]) ?? { self: new Set(), members: new Map() };
        const returned = new RegExp(String.raw`\breturn\s+${escapeRegExp(name)}\s*;`).test(body);
        // `return useCallback((key, values) => … t(key, values) …, [t])`: the translator behind a function that passes its key on,
        // which may also pass it on under another prefix: `say(`a.b.salon.${key}`, …)`.
        const forwarder = new RegExp(String.raw`\breturn\s+(?:useCallback\(\s*)?\(\s*(${NAME})\b[^)]*\)\s*(?::[^=]*)?=>`).exec(body);
        const forwards = forwarder !== null && new RegExp(String.raw`(?<![\w$.])${escapeRegExp(name)}\(\s*${escapeRegExp(forwarder[1])}\b`).test(body);
        if (returned || forwards) add(entry.self, namespace);
        if (forwards) {
          const prefixed = new RegExp(String.raw`(?<![\w$.])${NAME}\(\s*\`([A-Za-z0-9_.-]+)\.\$\{\s*${escapeRegExp(forwarder[1])}\s*\}\``, "g");
          for (const via of body.matchAll(prefixed)) add(entry.self, via[1]);
        }
        for (const object of body.matchAll(/\breturn\s*\{/g)) {
          const open = object.index + object[0].length - 1;
          const close = closingBracket(body, open);
          if (close === -1) continue;
          for (const [member, bound] of destructured(body.slice(open + 1, close))) {
            if (bound !== name) continue;
            if (!entry.members.has(member)) entry.members.set(member, new Set());
            add(entry.members.get(member), namespace);
          }
        }
        if (entry.self.size > 0 || entry.members.size > 0) hooks.set(hook[1], entry);
      }
    }
  }
  return hooks;
}

/**
 * The keys and prefixes one file names. Translators are tracked per variable
 * so `const tx = useTranslations("admin.preferences"); tx("title")` yields
 * `admin.preferences.title`. `hooks` (collectTranslatorHooks) adds the
 * translators a screen gets from a hook of the tree. `translators` is what
 * the file made for a namespace, by the name it holds them under.
 */
export function collectKeysFromSource(source, hooks = new Map()) {
  const keys = new Set();
  const prefixes = new Set();
  // A variable may be made with different namespaces in different functions
  // of one file (`const t = useTranslations("a")` … `const t =
  // useTranslations("b")`); a key named through it is kept under each.
  const namespaces = new Map();
  const bind = (name, namespace) => {
    if (!namespaces.has(name)) namespaces.set(name, new Set());
    namespaces.get(name).add(namespace);
  };
  for (const match of source.matchAll(new RegExp(String.raw`(?:const|let)\s+(${NAME})\s*=\s*(?:await\s+)?${TRANSLATOR_CALL}`, "g"))) {
    bind(match[1], match[2] ?? "");
  }
  // `const [t, rows] = await Promise.all([getTranslations({ locale, namespace: "a" }), readRows()])`: the translator is the element at its binding's place.
  for (const match of source.matchAll(/(?:const|let)\s*\[/g)) {
    const bindingsOpen = match.index + match[0].length - 1;
    const bindingsEnd = closingBracket(source, bindingsOpen);
    if (bindingsEnd === -1) continue;
    const all = /^\s*=\s*await\s+Promise\.all\(\s*\[/.exec(source.slice(bindingsEnd + 1, bindingsEnd + 80));
    if (!all) continue;
    const listOpen = bindingsEnd + all[0].length;
    const listEnd = closingBracket(source, listOpen);
    if (listEnd === -1) continue;
    const bindings = topLevelParts(source.slice(bindingsOpen + 1, bindingsEnd));
    const promises = topLevelParts(source.slice(listOpen + 1, listEnd));
    // A list that splits unevenly (a generic's comma) cannot be matched place by place.
    if (bindings.length !== promises.length) continue;
    bindings.forEach((binding, place) => {
      const name = new RegExp(`^\\s*(${NAME})\\s*$`).exec(binding)?.[1];
      const made = new RegExp(`^\\s*${TRANSLATOR_CALL}`).exec(promises[place]);
      if (name && made) bind(name, made[1] ?? "");
    });
  }
  // A pattern's translator handed in as `t: KitT` / `k: KitT` (components/patterns/kit-text.ts) reads `cg3Kit.<key>`.
  for (const match of source.matchAll(new RegExp(String.raw`(?<![\w$.])(${NAME})\??\s*:\s*KitT\b`, "g"))) bind(match[1], "cg3Kit");
  // `const t = useRecipeWords()` / `const { t } = useNightWords()` / `const words = useNightWords()` then `words.t("key")` / `const { t } = words`.
  const wordsOf = new Map();
  for (const match of source.matchAll(new RegExp(String.raw`(?:const|let)\s+(${NAME})\s*=\s*(${NAME})\(`, "g"))) {
    const hook = hooks.get(match[2]);
    if (!hook) continue;
    for (const namespace of hook.self) bind(match[1], namespace);
    if (hook.members.size > 0) wordsOf.set(match[1], hook);
    for (const [member, namespaces] of hook.members) for (const namespace of namespaces) bind(`${match[1]}.${member}`, namespace);
  }
  for (const match of source.matchAll(new RegExp(String.raw`(?:const|let)\s*\{([^}]*)\}\s*=\s*(${NAME})(\()?`, "g"))) {
    const hook = match[3] ? hooks.get(match[2]) : wordsOf.get(match[2]);
    if (!hook) continue;
    for (const [member, name] of destructured(match[1])) for (const namespace of hook.members.get(member) ?? []) bind(name, namespace);
  }
  // `const tt = useFallbackTranslator(t)`: tt("key", "English") names a key, under the namespace of `t`.
  const declared = new Map([...namespaces].map(([name, set]) => [name, new Set(set)]));
  const fallbackTranslators = new Set();
  for (const match of source.matchAll(
    /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*useFallbackTranslator\(\s*([A-Za-z_$][\w$]*)?/g,
  )) {
    fallbackTranslators.add(match[1]);
    if (match[2] && namespaces.has(match[2])) namespaces.set(match[1], new Set(namespaces.get(match[2])));
  }
  const isTranslator = (name) =>
    name === "t" ||
    name === "tt" ||
    /^t[A-Z][\w$]*$/.test(name) ||
    name === "label" ||
    namespaces.has(name) ||
    fallbackTranslators.has(name);
  const withNamespace = (name, key) => {
    const set = namespaces.get(name);
    if (!set || set.size === 0) return [key];
    return [...set].map((namespace) => (namespace ? `${namespace}.${key}` : key));
  };
  // A local `const t = (key, fallback) => tSafe(`a.b.${key}`, fallback)` is a translator for "a.b" (under the namespace of the one it calls).
  for (const match of source.matchAll(
    new RegExp(String.raw`(?:const|let)\s+(t|tt|t[A-Z][\w$]*|label)\s*=\s*\(\s*(${NAME})\b[^)]*\)\s*(?::[^=]*)?=>\s*(${NAME})\(\s*\`([A-Za-z0-9_.-]+)\.\$\{\s*\2\s*\}\``, "g"),
  )) {
    if (!isTranslator(match[3]) || match[3] === match[1]) continue;
    for (const candidate of withNamespace(match[3], match[4])) {
      bind(match[1], candidate);
      declared.set(match[1], new Set([...(declared.get(match[1]) ?? []), candidate]));
    }
  }
  // t("key") / tx.has("key") / t.rich("key") / t.raw("key") / words.t("key")
  const CALLEE = String.raw`(?<![\w$.])(${NAME}(?:\.${NAME})*?)${METHODS}\(\s*`;
  for (const match of source.matchAll(new RegExp(String.raw`${CALLEE}(?:"([A-Za-z0-9_.-]+)"|'([A-Za-z0-9_.-]+)')(?!\s*\+)`, "g"))) {
    if (!isTranslator(match[1])) continue;
    keys.add(withNamespace(match[1], match[2] ?? match[3]));
  }
  // t("a.b." + x) keeps everything under `a.b.`
  for (const match of source.matchAll(new RegExp(String.raw`${CALLEE}(?:"([A-Za-z0-9_.-]*\.)"|'([A-Za-z0-9_.-]*\.)')\s*\+`, "g"))) {
    if (!isTranslator(match[1])) continue;
    for (const candidate of withNamespace(match[1], match[2] ?? match[3])) prefixes.add(candidate);
  }
  // t(`a.b.${x}`) keeps everything under `a.b.`
  for (const match of source.matchAll(new RegExp(String.raw`${CALLEE}\`([A-Za-z0-9_.-]*)\$\{`, "g"))) {
    if (!isTranslator(match[1])) continue;
    const stem = match[2].replace(/\.?$/, "");
    for (const candidate of withNamespace(match[1], stem)) {
      const prefix = candidate.replace(/\.$/, "");
      if (prefix) prefixes.add(`${prefix}.`);
    }
  }
  // messageTemplate(t, "key", …)
  for (const match of source.matchAll(/messageTemplate\(\s*\w+\s*,\s*["']([A-Za-z0-9_.-]+)["']/g)) {
    keys.add([match[1]]);
  }
  // `// i18n-keys: a.b, a.c` and `// i18n-prefix: a.b.` for keys built at runtime.
  for (const match of source.matchAll(/i18n-keys:[ \t]*([A-Za-z0-9_., \t-]+)/g)) {
    for (const key of match[1].split(",").map((part) => part.trim()).filter(Boolean)) keys.add([key]);
  }
  for (const match of source.matchAll(/i18n-prefix:\s*([A-Za-z0-9_.-]+)/g)) {
    prefixes.add(match[1].endsWith(".") ? match[1] : `${match[1]}.`);
  }
  return { keys, prefixes, translators: declared };
}

function collectKeys() {
  const keys = new Set();
  const prefixes = new Set();
  const sources = [];
  for (const dir of SCAN_DIRS) {
    let files;
    try {
      files = [...sourceFiles(path.join(ROOT, dir))];
    } catch {
      continue;
    }
    for (const file of files) sources.push(readFileSync(file, "utf8"));
  }
  const hooks = collectTranslatorHooks(sources);
  for (const source of sources) {
    const found = collectKeysFromSource(source, hooks);
    for (const key of found.keys) keys.add(key);
    for (const prefix of found.prefixes) prefixes.add(prefix);
  }
  return { keys, prefixes };
}

function readLocale(file) {
  try {
    return flattenMessages(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return {};
  }
}

function sourceLocale(repo, sha, locale) {
  const bytes = execFileSync("git", ["-C", repo, "show", `${sha}:locales/${locale}.json`], {
    maxBuffer: 64 * 1024 * 1024,
  });
  return flattenMessages(JSON.parse(bytes.toString("utf8")));
}

function nest(flat) {
  const tree = {};
  for (const key of Object.keys(flat).sort()) setMessage(tree, key, flat[key]);
  return tree;
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const sourceIndex = args.indexOf("--source");
  const sha = sourceIndex === -1 ? defaultSourceSha() : args[sourceIndex + 1];
  const repo = sourceRepo();

  const locales = readdirSync(LOCALES_DIR)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -5));
  if (!locales.includes("en")) throw new Error("locales/en.json is missing.");

  const current = Object.fromEntries(locales.map((locale) => [locale, readLocale(path.join(LOCALES_DIR, `${locale}.json`))]));
  const source = Object.fromEntries(locales.map((locale) => [locale, sourceLocale(repo, sha, locale)]));
  const { keys, prefixes } = collectKeys();

  // The English key set: used keys, prefixed families and whole namespaces,
  // drawn from this tree's en and main-app's en.
  const universe = new Set([...Object.keys(current.en), ...Object.keys(source.en)]);
  const keep = new Set();
  const missing = [];
  for (const candidates of keys) {
    const known = candidates.filter((key) => universe.has(key));
    if (known.length === 0) missing.push(candidates.join(" | "));
    for (const key of known) keep.add(key);
  }
  for (const key of universe) {
    const namespace = key.split(".")[0];
    const whole = WHOLE_NAMESPACES[namespace];
    // An "own" namespace never takes main-app's keys, not even by family.
    if (whole === "own" && !(key in current.en)) continue;
    const english = current.en[key] ?? source.en[key] ?? "";
    const residue =
      DROPPED_KEYS.has(key) || RESIDUE_PATTERN.test(key) || RESIDUE_PATTERN.test(String(english));
    if (whole !== undefined && !residue) keep.add(key);
    for (const prefix of prefixes) if (key.startsWith(prefix) && !residue) keep.add(key);
  }
  if (missing.length > 0) {
    console.error(`${missing.length} key(s) used in source are in neither locales/en.json nor main-app@${sha.slice(0, 8)}:`);
    for (const key of missing.sort()) console.error(`  ${key}`);
    console.error("Add them to locales/en.json and the other 17 files, then run this again.");
    process.exitCode = 1;
    return;
  }

  let changed = 0;
  const untranslated = new Map();
  for (const locale of locales) {
    const flat = {};
    for (const key of keep) {
      const own = current[locale][key];
      const ported = source[locale][key];
      const value = own !== undefined ? own : ported !== undefined ? ported : current.en[key] ?? source.en[key];
      if (own === undefined && ported === undefined && locale !== "en") {
        untranslated.set(locale, (untranslated.get(locale) ?? 0) + 1);
      }
      flat[key] = value;
    }
    const next = `${JSON.stringify(nest(flat), null, 2)}\n`;
    const file = path.join(LOCALES_DIR, `${locale}.json`);
    let previous = "";
    try {
      previous = readFileSync(file, "utf8");
    } catch {
      // new file
    }
    if (previous !== next) {
      changed += 1;
      if (!check) writeFileSync(file, next);
    }
  }
  const summary = `i18n:prune — ${keep.size} keys (${keys.size} named in source, ${prefixes.size} families, namespaces ${Object.keys(WHOLE_NAMESPACES).join(", ")}) from main-app@${sha.slice(0, 8)}; ${changed} of ${locales.length} files ${check ? "would change" : "written"}.`;
  if (untranslated.size > 0) {
    console.log(
      `  carrying English for keys this tree defines without a translation: ${[...untranslated.entries()].map(([locale, count]) => `${locale} ${count}`).join(", ")}`,
    );
  }
  if (check && changed > 0) {
    console.error(summary);
    console.error("Run `node scripts/i18n/prune.mjs` and commit the locale files.");
    process.exitCode = 1;
    return;
  }
  console.log(summary);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`i18n:prune: ${error.message}`);
    process.exitCode = 1;
  }
}
