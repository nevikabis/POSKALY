import type { PriceListDetail } from "./pl-api";
import { num } from "./pl-api";

/** The header as `PUT /price-lists/:id` takes it (saved whole): the record's values with `patch` over them and the `version` read. */
export function headerBody(detail: PriceListDetail, patch: Partial<{ name: string; kind: PriceListDetail["kind"]; notes: string | null; validFrom: string | null; validTo: string | null; windows: PriceListDetail["windows"]; rulePercentOff: number | null; roundTo: number | null }> = {}) {
  return {
    name: detail.name,
    kind: detail.kind,
    currency: detail.currency,
    notes: detail.notes,
    validFrom: detail.validFrom,
    validTo: detail.validTo,
    windows: detail.windows,
    rulePercentOff: detail.rulePercentOff === null ? null : num(detail.rulePercentOff),
    roundTo: detail.roundTo === null ? null : num(detail.roundTo),
    ...patch,
    version: detail.version,
  };
}
