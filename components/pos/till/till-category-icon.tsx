"use client";

import { CategoryIcon } from "@/components/catalog/category-icon";
import { FlaskConical } from "@/components/icons/i/flask-conical";
import { Stethoscope } from "@/components/icons/i/stethoscope";
import { useTillIndustry } from "./use-till-industry";
import { clinicGlyphOf } from "@/lib/pos/clinic-till-words";

/**
 * Clinic port D (posmic CLN-D, D-944): a category's icon on the till (the rail, the product tiles, the cart lines): the category's own, except that a
 * clinic's till draws a salon's glyph as a clinic's (lib/pos/clinic-till-words.ts: no scissors on a lab test).
 */
export function TillCategoryIcon({ icon, className }: { icon: string | null | undefined; className?: string }) {
  const glyph = clinicGlyphOf(useTillIndustry(), icon);
  if (glyph === "lab") return <FlaskConical aria-hidden className={className} />;
  if (glyph === "doctor") return <Stethoscope aria-hidden className={className} />;
  return <CategoryIcon icon={icon} className={className} />;
}
