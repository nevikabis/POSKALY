import { messageContract } from './messages.mjs';

/**
 * One locale file against English (the owner translates by hand, so a locale
 * may lack keys: lib/i18n/messages.ts merges English under every locale and a
 * missing key reads in English).
 *
 * - `failures`: what must still be fixed. A key the file holds that English
 *   does not, an empty text, arguments or tags that differ from English, and
 *   text that is not valid ICU.
 * - `missing`: English keys the file lacks. Allowed, never a failure.
 *
 * @param {Map<string, string>} contracts English key -> messageContract(text)
 * @param {Record<string, string>} source flattened English messages
 * @param {Record<string, string>} messages one locale's flattened messages
 * @param {string} label the locale file's name, for the failure lines
 * @returns {{ failures: string[], missing: string[] }}
 */
export function compareLocale(contracts, source, messages, label) {
  const failures = [];
  const missing = [];
  for (const [key, contract] of contracts) {
    if (messages[key] === undefined) { missing.push(key); continue; }
    if (source[key].trim() && !messages[key].trim()) failures.push(`${label}: empty ${key}`);
    try {
      if (messageContract(messages[key]) !== contract) failures.push(`${label}: arguments/tags differ at ${key}`);
    } catch { failures.push(`${label}: invalid ICU at ${key}`); }
  }
  for (const key of Object.keys(messages)) {
    if (!contracts.has(key)) failures.push(`${label}: extra ${key} (not in en.json)`);
  }
  return { failures, missing };
}

/** @param {Record<string, string>} source flattened English messages */
export function englishContracts(source) {
  return new Map(Object.entries(source).map(([key, text]) => [key, messageContract(text)]));
}
