/**
 * Posmic POS-107 S13: what a shop's Overview puts before its sales chart, by business type. A shop that sells things off a shelf
 * (general retail, grocery, fashion, electronics, hardware) puts what needs attention first (low stock, late, owing) and the
 * viewer's targets; a pharmacy opens on its stock strip (components/dashboard/pharmacy-day-widget.tsx). Every other type keeps
 * its own Overview. Pure.
 */
const ATTENTION_FIRST: ReadonlySet<string> = new Set(["general_retail", "grocery", "fashion", "electronics", "electronics_installments", "hardware", "auto_parts"]);

/** Whether the type's Overview puts the viewer's attention and targets before the sales chart. */
export function attentionFirstFor(businessType: string | undefined): boolean {
  return businessType !== undefined && ATTENTION_FIRST.has(businessType);
}
