"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslations } from "next-intl";

/**
 * The required line (owner, 26 Nov 2026: "on click, a required line should show under the field name saying it is
 * required, not just a red star"). Mounted once at an app's root, it listens to the whole page:
 *
 * - a click on a disabled submit button (the kit's Button lets such a click fall through to its parent, as
 *   `disabled:pointer-events-none`), and a form's submit, look in that form (or its dialog) for the fields whose
 *   label is starred (`Label required`, or a control with `required` or `aria-required`) and that are still empty;
 * - each such label gets `data-missing` with the words ("This field is required."), which the stylesheet writes on a
 *   line of its own under the field's name (globals.css), and its control gets `aria-invalid` (the red edge);
 * - typing into the field, or choosing, clears its line. The first missing field is scrolled to and focused.
 *
 * It changes no form's own rules: a form that sends sends, one that waits still waits; this only says why.
 */

type Messages = { required: string; atLeast: (count: number) => string };

const CONTROL = "input:not([type=hidden]), textarea, select, [role=combobox]";
const LABEL = '[data-slot="label"], [data-slot="form-label"]';
/** What the line set, so only those are cleared (a control's own `aria-invalid` stays the form's). */
const MARK = "data-required-reveal";

function controlOf(label: HTMLElement): HTMLElement | null {
  const id = label.getAttribute("for");
  if (id) {
    const byId = document.getElementById(id);
    if (byId) return byId.matches(CONTROL) ? byId : byId.querySelector<HTMLElement>(CONTROL) ?? byId;
  }
  return label.parentElement?.querySelector<HTMLElement>(CONTROL) ?? null;
}

function isRequiredLabel(label: HTMLElement): boolean {
  if (label.hasAttribute("data-required")) return true;
  // The stylesheet's automatic star: a label beside a control that holds `required` or `aria-required`.
  const control = controlOf(label);
  return Boolean(control && (control.hasAttribute("required") || control.getAttribute("aria-required") === "true"));
}

function hidden(control: HTMLElement): boolean {
  return (control as HTMLInputElement).disabled === true || control.getClientRects().length === 0;
}

/** Why the control is not filled yet, or null when it is (or it is a kind this cannot read). */
function problemOf(control: HTMLElement, messages: Messages): string | null {
  if (control instanceof HTMLInputElement) {
    if (control.type === "checkbox") return control.checked ? null : messages.required;
    if (control.type === "radio") {
      const group = control.name ? document.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${CSS.escape(control.name)}"]`) : [control];
      return Array.from(group).some((radio) => radio.checked) ? null : messages.required;
    }
  }
  if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement) {
    const value = control.value.trim();
    if (value === "") return messages.required;
    const min = (control as HTMLInputElement).minLength;
    if (min > 0 && value.length < min) return messages.atLeast(min);
    return null;
  }
  // A kit Select's trigger: Radix marks it while it shows the placeholder.
  if (control.getAttribute("role") === "combobox") return control.hasAttribute("data-placeholder") ? messages.required : null;
  return null;
}

function clear(label: HTMLElement, control: HTMLElement | null) {
  label.removeAttribute("data-missing");
  if (control?.hasAttribute(MARK)) {
    control.removeAttribute(MARK);
    control.removeAttribute("aria-invalid");
  }
}

/** Marks the scope's starred fields that are still empty; true when one was. */
export function revealRequired(scope: ParentNode, messages: Messages): boolean {
  let first: HTMLElement | null = null;
  for (const label of Array.from(scope.querySelectorAll<HTMLElement>(LABEL))) {
    if (!isRequiredLabel(label)) continue;
    const control = controlOf(label);
    if (!control || hidden(control)) continue;
    const problem = problemOf(control, messages);
    if (!problem) {
      clear(label, control);
      continue;
    }
    label.setAttribute("data-missing", problem);
    if (control.getAttribute("aria-invalid") !== "true") {
      control.setAttribute("aria-invalid", "true");
      control.setAttribute(MARK, "");
    }
    first ??= control;
  }
  if (first) {
    first.scrollIntoView?.({ block: "center", behavior: "smooth" });
    first.focus({ preventScroll: true });
  }
  return first !== null;
}

/** Where a button's fields are: its form, else its dialog or drawer, else the page's main part. */
function scopeOf(element: Element): ParentNode {
  const form = (element as HTMLButtonElement).form ?? element.closest("form");
  return form ?? element.closest('[role="dialog"], [data-slot="sheet-content"], main') ?? document.body;
}

/** The disabled submit button under a click that fell through it to `target` (its parent, or a wrapper). */
function disabledSubmitAt(target: Element, x: number, y: number): HTMLButtonElement | null {
  for (const button of Array.from(target.querySelectorAll<HTMLButtonElement>("button:disabled"))) {
    if (button.type !== "submit" || button.getAttribute("aria-busy") === "true") continue;
    const box = button.getBoundingClientRect();
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return button;
  }
  return null;
}

export function RequiredReveal() {
  const t = useTranslations("ui");
  const messages = useRef<Messages>({ required: "This field is required.", atLeast: (count) => `At least ${count} characters.` });
  // Kept current after each render (never written during it), for the listeners below that read it.
  useLayoutEffect(() => {
    messages.current = {
      required: t.has("requiredField") ? t("requiredField") : "This field is required.",
      atLeast: (count) => (t.has("requiredAtLeast") ? t("requiredAtLeast", { count }) : `At least ${count} characters.`),
    };
  });

  useEffect(() => {
    // A field filled since its line showed (typed, ticked, or chosen in a kit Select, which sends no input event)
    // loses its line; checked after each input, change and click.
    function recheck() {
      for (const label of Array.from(document.querySelectorAll<HTMLElement>("[data-missing]"))) {
        const control = controlOf(label);
        if (!control || hidden(control) || !problemOf(control, messages.current)) clear(label, control);
      }
    }
    function onClick(event: MouseEvent) {
      if (event.target instanceof Element) {
        const button = disabledSubmitAt(event.target, event.clientX, event.clientY);
        if (button) {
          revealRequired(scopeOf(button), messages.current);
          return;
        }
      }
      if (document.querySelector("[data-missing]")) requestAnimationFrame(recheck);
    }
    function onSubmit(event: Event) {
      if (event.target instanceof HTMLFormElement) revealRequired(event.target, messages.current);
    }
    function onEdit() {
      if (document.querySelector("[data-missing]")) recheck();
    }
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    document.addEventListener("input", onEdit, true);
    document.addEventListener("change", onEdit, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit, true);
      document.removeEventListener("input", onEdit, true);
      document.removeEventListener("change", onEdit, true);
    };
  }, []);

  return null;
}
