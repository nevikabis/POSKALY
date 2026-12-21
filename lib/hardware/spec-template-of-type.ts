/**
 * BT HP2 (D-750): the specification template a business type is offered on the product page while it holds no field
 * (core `specs/spec-templates.ts` SPEC_TEMPLATE_BY_TYPE; electronics keeps D-770's own path). Pure, server- and client-safe.
 */
export const SPEC_TEMPLATE_OF_TYPE: Readonly<Record<string, "hardware" | "auto_parts">> = { hardware: "hardware", auto_parts: "auto_parts" };
