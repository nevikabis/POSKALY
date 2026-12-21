"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Lock } from "@/components/icons/i/lock";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * Tax fields on the shop's own forms are set by the platform (tax plan §5, UI-SPEC §4). A locked field keeps its label
 * and shows its real value; it is read-only and still reachable by keyboard and screen reader. One line of text,
 * `TaxLockedNote`, says why, under the group of locked fields. The server refuses a changed tax field anyway
 * (`TAX_PLATFORM_ONLY`): this is the state the form shows so nobody types into a field that cannot save.
 * The policy that unlocks a group of fields is `lib/tax/tax-form-policy.ts`.
 */

/** The words under a group of locked fields (UI-SPEC §1.2). */
export function useTaxLockedText(): string {
  const tSafe = useFallbackTranslator(useTranslations());
  return tSafe("tax.locked.note", "Set by the platform. Ask support to change it.");
}

/** The lock at the end of a label: decorative, the note carries the words. */
export function TaxLockMark() {
  return (
    <span className="inline-flex align-middle text-ink-3" data-tax-lock-mark aria-hidden>
      <Lock aria-hidden className="size-3.5" />
    </span>
  );
}

/** The one line under a group of locked fields; the controls point at it with `aria-describedby={id}`. */
export function TaxLockedNote({ id, children }: { id: string; children?: ReactNode }) {
  const text = useTaxLockedText();
  return (
    <p id={id} className="text-small text-ink-2" data-tax-locked-note>
      {children ?? text}
    </p>
  );
}

/**
 * The attributes of a locked control: focusable and announced, never `disabled` (a disabled control loses contrast and
 * the keyboard). Pair with `ignoreChange` on a switch or checkbox, `readOnly` on an input.
 */
export function lockedControlProps(locked: boolean, noteId?: string) {
  return locked ? ({ "aria-disabled": true, "aria-describedby": noteId, "data-tax-locked": true } as const) : {};
}

/** The change handler of a locked switch or checkbox: it keeps showing what it was given. */
export const ignoreChange = (): void => undefined;

/** `value` without `keys`: what a form sends when those fields are locked, so the server never sees a value it did not hold. */
export function withoutKeys<T extends object, K extends keyof T>(value: T, keys: readonly K[]): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) delete copy[key];
  return copy;
}
