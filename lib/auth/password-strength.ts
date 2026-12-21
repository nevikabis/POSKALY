/**
 * G2: how hard a new password is to guess, from zxcvbn (@zxcvbn-ts), for the
 * meter under every "new password" field. Advice only: the admin's rules in
 * `password-rules.ts` decide what may be saved, and the server decides last.
 *
 * Everything here loads on first use, by dynamic import: the dictionaries are
 * megabytes, and the sign-in page (which has no new password) must not carry
 * them. The common lists and English load for every language, since English
 * words turn up in passwords everywhere; a language with its own pack adds
 * it. One checker per pack is kept for the life of the page.
 */

import type { ZxcvbnFactory } from "@zxcvbn-ts/core";

export type StrengthScore = 0 | 1 | 2 | 3 | 4;

type LanguagePack = { dictionary: Record<string, string[]> };

// By the app's locale code. Literal paths, so the bundler splits each into its
// own chunk; a locale without a pack gets the common lists and English.
const LANGUAGE_PACKS: Record<string, () => Promise<LanguagePack>> = {
  ar: () => import("@zxcvbn-ts/language-ar"),
  de: () => import("@zxcvbn-ts/language-de"),
  es: () => import("@zxcvbn-ts/language-es-es"),
  fr: () => import("@zxcvbn-ts/language-fr"),
  ja: () => import("@zxcvbn-ts/language-ja"),
  nl: () => import("@zxcvbn-ts/language-nl-be"),
  tr: () => import("@zxcvbn-ts/language-tr"),
};

const checkers = new Map<string, Promise<ZxcvbnFactory>>();

function loadChecker(locale: string): Promise<ZxcvbnFactory> {
  const key = locale in LANGUAGE_PACKS ? locale : "en";
  let checker = checkers.get(key);
  if (!checker) {
    checker = (async () => {
      const [{ ZxcvbnFactory }, common, english, local] = await Promise.all([
        import("@zxcvbn-ts/core"),
        import("@zxcvbn-ts/language-common"),
        import("@zxcvbn-ts/language-en"),
        LANGUAGE_PACKS[key]?.() ?? Promise.resolve(null),
      ]);
      return new ZxcvbnFactory({
        graphs: common.adjacencyGraphs,
        dictionary: { ...common.dictionary, ...english.dictionary, ...local?.dictionary },
        useLevenshteinDistance: true,
      });
    })();
    // A failed chunk load (offline) is tried again next time, not remembered.
    checker.catch(() => checkers.delete(key));
    checkers.set(key, checker);
  }
  return checker;
}

/**
 * The person's email, name and the store name as zxcvbn "user inputs", so a
 * password built from them scores low. zxcvbn matches whole dictionary words,
 * so each value is also split into its parts (jane.doe@shop.com → jane, doe,
 * shop).
 */
export function strengthUserInputs(values: ReadonlyArray<string | null | undefined>): string[] {
  const words = new Set<string>();
  for (const raw of values) {
    const value = raw?.trim().toLowerCase();
    if (!value) continue;
    words.add(value);
    for (const part of value.split(/[^\p{L}\p{M}\p{N}]+/u)) {
      if ([...part].length >= 3) words.add(part);
    }
  }
  return [...words];
}

export async function scorePassword(
  password: string,
  options: { locale: string; userInputs?: ReadonlyArray<string | null | undefined> },
): Promise<StrengthScore> {
  const checker = await loadChecker(options.locale);
  return checker.check(password, strengthUserInputs(options.userInputs ?? [])).score;
}
