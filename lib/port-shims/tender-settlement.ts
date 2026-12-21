import "server-only";

import {
  registerTenderKind as registerPosifyTenderKind,
  type TenderKindDefinition,
  type TenderSettleContext as PosifyTenderSettleContext,
} from "@/lib/sales/tenders";
import type { TenderKind } from "@/lib/settings/sections/tenders";

/**
 * BT port wave 4: posmic's open tender registry (`sales/tender-settlement`), on Posify's (lib/sales/tenders.ts). A kind is
 * registered as posmic writes it; its fields map to Posify's: `online` (never taken offline) is `offline: false`, `drawer`
 * (counts in the drawer) is `cash`. Posify has no per-channel kinds: `channels` is dropped (both the till and the back
 * office take the kind).
 */

export type TenderSettleContext = PosifyTenderSettleContext;

export interface PortTenderKind {
  kind: TenderKind;
  online?: boolean;
  requiresCustomer: boolean;
  drawer?: boolean;
  reference: boolean;
  channels?: readonly string[];
  enabledBy?: TenderKindDefinition["enabledBy"];
  validate?: TenderKindDefinition["validate"];
  settle?: TenderKindDefinition["settle"];
  reverse?: TenderKindDefinition["reverse"];
}

export function registerTenderKind(definition: PortTenderKind): void {
  registerPosifyTenderKind({
    kind: definition.kind,
    offline: definition.online !== true,
    requiresCustomer: definition.requiresCustomer,
    cash: definition.drawer === true,
    reference: definition.reference,
    ...(definition.enabledBy ? { enabledBy: definition.enabledBy } : {}),
    ...(definition.validate ? { validate: definition.validate } : {}),
    ...(definition.settle ? { settle: definition.settle } : {}),
    ...(definition.reverse ? { reverse: definition.reverse } : {}),
  });
}
