import { POSWorkspace } from "@/components/pos/pos-workspace";
import type { POSSettings } from "@/lib/pos/pos-types";
import type { TillBranch } from "@/lib/locations/registers";

interface POSPageShellProps {
  settings: POSSettings;
  branches: TillBranch[];
  cashierName: string | null;
}

/**
 * The server half of the register page (main-app's pos-page-shell, without
 * the product query: the catalogue is read once the device's register is
 * known, which only the browser knows). The skeleton streams from
 * loading.tsx; the workspace mounts with the settings and the registers.
 *
 * `data-pos-till` marks a till that rendered: the page streams behind its
 * loading boundary, so a refusal or an error inside it still answers 200, and
 * the service worker keeps only a document that carries the mark (public/sw.js).
 */
export function POSPageShell({ settings, branches, cashierName }: POSPageShellProps) {
  return (
    <>
      <span hidden data-pos-till="" />
      <POSWorkspace settings={settings} branches={branches} cashierName={cashierName} />
    </>
  );
}
