import { Ban } from "@/components/icons/i/ban";
import { CircleAlert } from "@/components/icons/filled/circle-alert";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { Lock } from "@/components/icons/filled/lock";
import { PackageCheck } from "@/components/icons/i/package-check";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
import { Undo2 } from "@/components/icons/i/undo-2";
import type { StatusEntry } from "@/lib/status-registry";
import type { CodeState } from "./digital-client";

/**
 * CG3 W3-T7 (design/IN-DG.md § Rules for this file): `CODE_STATES`, the states of a code in a pool, for K0 `StatusMark`: family,
 * icon and word (the catalogue key `cg3Dg.code.<state>`; the English is the fallback in `CODE_STATE_WORDS`). Deliveries use K6's
 * `DELIVERY_STATES` as they are.
 */
export const CODE_STATES: Record<CodeState, StatusEntry> = {
  available: { family: "success", icon: PackageCheck, labelKey: "cg3Dg.code.available" },
  held: { family: "info", icon: Lock, labelKey: "cg3Dg.code.held" },
  sold: { family: "neutral", icon: ShoppingBag, labelKey: "cg3Dg.code.sold" },
  revoked: { family: "warning", icon: Undo2, labelKey: "cg3Dg.code.revoked" },
  void: { family: "neutral", icon: Ban, labelKey: "cg3Dg.code.void" },
  // BT T5 Digital Goods (D-762): reported not working and replaced.
  defective: { family: "danger", icon: CircleAlert, labelKey: "btDg.code.defective" },
};

export const CODE_STATE_WORDS: Record<CodeState, string> = { available: "Available", held: "Held", sold: "Sold", revoked: "Revoked", void: "Void", defective: "Defective" };

export const DELIVERY_WORDS = { code: "Code from a pool", file: "File download", provider: "Provider call", credit: "Service credit" } as const;

/** What each event of the fulfilment log is called (DG5). */
export const EVENT_WORDS: Record<string, string> = {
  "code.sent": "Code sent",
  "link.sent": "Link sent",
  "credit.added": "Credit added",
  "provision.create": "Provider create",
  "provision.revoke": "Provider revoke",
  "code.revoke": "Code revoked",
  "link.revoke": "Link closed",
  "credit.revoke": "Credit reversed",
};


/** The product's setup pill (DG1 "Not set up", DG2 "Ready"): family, icon and word. */
export const SETUP_STATES = {
  ready: { family: "success", icon: CircleCheck, labelKey: "cg3Dg.setup.ready" },
  not_set_up: { family: "warning", icon: CircleAlert, labelKey: "cg3Dg.setup.notSetUp" },
} as const satisfies Record<string, StatusEntry>;
