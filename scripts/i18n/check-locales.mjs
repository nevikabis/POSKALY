import { readFile, readdir } from 'node:fs/promises';
import { flattenMessages } from './messages.mjs';
import { compareLocale, englishContracts } from './locale-gaps.mjs';
import { keyUsage } from './unused-keys.mjs';

/**
 * pnpm check:i18n — the 18 locale files against English and against the code.
 *
 * - English is the source: locales/en.json holds every key the code names and
 *   no key the code leaves unused (scripts/i18n/unused-keys.mjs; `--remove`
 *   deletes unused keys from all 18 files). A key built at runtime is
 *   declared next to the code that builds it with `// i18n-keys: a.b, a.c`
 *   or `// i18n-prefix: a.b.`.
 * - A locale file may lack keys: the owner translates by hand, and a missing
 *   key reads in English (lib/i18n/messages.ts). That is reported, not failed;
 *   the keys per language are listed by `node scripts/i18n/to-translate.mjs`.
 * - A locale file may not hold a key English lacks, and every message it does
 *   hold keeps the English arguments and tags and parses as ICU.
 */
const source = flattenMessages(JSON.parse(await readFile('locales/en.json', 'utf8')));
const contracts = englishContracts(source);
const failures = [];
const gaps = [];
for (const file of (await readdir('locales')).filter(file=>file.endsWith('.json')).sort()) {
  const messages = flattenMessages(JSON.parse(await readFile(`locales/${file}`, 'utf8')));
  const result = compareLocale(contracts, source, messages, file);
  failures.push(...result.failures);
  if (result.missing.length) gaps.push(`${file.replace(/\.json$/, '')}: ${result.missing.length}`);
}
const usage = keyUsage();
for (const key of usage.unused) failures.push(`en.json: unused ${key} (no code names it; node scripts/i18n/unused-keys.mjs --remove)`);
for (const entry of usage.missing) failures.push(`${entry.file}: names ${entry.key}, which en.json does not hold`);
if (gaps.length) {
  console.log(`missing in ${gaps.join(', ')}: falls back to English (owner translates; list with node scripts/i18n/to-translate.mjs)`);
}
if (failures.length) {
  console.error(failures.slice(0,50).join('\n'));
  console.error(`${failures.length} localization errors. A key a locale lacks is allowed; the rest must be fixed before building.`);
  process.exitCode=1;
} else {
  console.log(`English holds ${contracts.size} keys; every key the code names exists, every key is used, and every translation keeps the English arguments and tags.`);
}
