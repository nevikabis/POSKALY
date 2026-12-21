#!/usr/bin/env node
/**
 * Is this tree ready to be zipped for buyers? (docs/PACKAGING.md §1)
 *
 *   pnpm check:release
 *
 * With the purchase-code check switched off (`LICENSE_CHECK_ENABLED = false`
 * in lib/install/license.ts, as 1.0 ships) the install has no license step,
 * so there is nothing to fill and this passes.
 *
 * With it on, fails, naming what to fill in, while a buyer's install could not
 * pass the license step: Posify's Envato item id missing from
 * `lib/install/envato-item.ts` or from `.env.example`, the two disagreeing, or
 * `.env.example` giving no license server address. Not one of the everyday
 * gates: it is red until CodeCanyon has assigned the item id, by design.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");

/**
 * Whether lib/install/license.ts has the purchase-code check on: true, false,
 * or null when the switch cannot be read.
 */
/** @param {string} licenseModule */
export function licenseCheckEnabled(licenseModule) {
  const flag = licenseModule.match(/export\s+const\s+LICENSE_CHECK_ENABLED\s*(?::\s*boolean\s*)?=\s*(true|false)\s*;/);
  return flag ? flag[1] === "true" : null;
}

/**
 * What stops the zip. `licenseModule` is lib/install/license.ts's text: with
 * the check off nothing about the license is needed. Left out, the check is
 * taken to be on.
 *
 * @param {{ itemModule: string, envExample: string, licenseModule?: string }} files
 * @returns {string[]}
 */
export function releaseProblems({ itemModule, envExample, licenseModule }) {
  if (licenseModule !== undefined) {
    const enabled = licenseCheckEnabled(licenseModule);
    if (enabled === null) return ["lib/install/license.ts: LICENSE_CHECK_ENABLED could not be read."];
    if (!enabled) return [];
  }

  const problems = [];
  const code = itemModule.match(/POSIFY_ENVATO_ITEM_ID\s*:\s*string\s*\|\s*null\s*=\s*(null|"([^"]*)")/);
  const codeItem = code?.[2] ?? null;
  const envLine = (name) => envExample.split(/\r?\n/).find((line) => line.startsWith(`${name}=`))?.slice(name.length + 1).trim() ?? "";
  const envItem = envLine("ENVATO_ITEM_ID");
  const server = envLine("LICENSE_SERVER_URL");
  const isItem = (value) => /^\d{1,12}$/.test(value ?? "");

  if (!code) problems.push("lib/install/envato-item.ts: POSIFY_ENVATO_ITEM_ID could not be read.");
  else if (!isItem(codeItem)) problems.push("lib/install/envato-item.ts: write Posify's Envato item id into POSIFY_ENVATO_ITEM_ID.");
  if (!isItem(envItem)) problems.push(".env.example: fill ENVATO_ITEM_ID= with Posify's Envato item id.");
  if (isItem(codeItem) && isItem(envItem) && codeItem !== envItem) {
    problems.push(`The item ids differ: ${codeItem} in lib/install/envato-item.ts, ${envItem} in .env.example.`);
  }
  if (!/^https:\/\/[^\s/]+\/\S*$/.test(server)) {
    problems.push(".env.example: fill LICENSE_SERVER_URL= with the live license server's https address.");
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const licenseModule = read("lib/install/license.ts");
  const problems = releaseProblems({ itemModule: read("lib/install/envato-item.ts"), envExample: read(".env.example"), licenseModule });
  if (problems.length > 0) {
    console.error(`check:release — not ready to zip (docs/PACKAGING.md §1):\n${problems.map((line) => `  - ${line}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    licenseCheckEnabled(licenseModule)
      ? "check:release — the item id and the license server's address are filled in."
      : "check:release — the purchase-code check is off (LICENSE_CHECK_ENABLED = false), so no item id or license server is needed.",
  );
}
