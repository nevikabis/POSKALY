/**
 * TAX-D5b (Directive 1142, Arts. 10(9), 12(3)): the certified build's fiscal version and checksum, the pair the
 * Authority records. Plain data and one function, apart from the badge that draws them (components/common/fiscal-build-badge.tsx),
 * so each app's lib/version.ts (in every page's first load) reads the pair without carrying the badge's JSX (D-747 trim).
 * The pair is baked into each app when it is built (`pnpm fiscal:checksum`, deploy/Dockerfile).
 */
export interface FiscalBuildInfo {
  version: string;
  checksum: string;
}

/** The pair a build baked in, or null when it named none (a blank version or checksum is none, never half a pair). */
export function fiscalBuildOf(version: string | undefined, checksum: string | undefined): FiscalBuildInfo | null {
  const shown = { version: version?.trim() ?? "", checksum: checksum?.trim() ?? "" };
  return shown.version && shown.checksum ? shown : null;
}
