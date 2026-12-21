/**
 * BT Wave 3 Lane H6 (D-790): a lost-and-found item's hand-back signature, pure (lost-found-section.tsx and its test). A
 * signature drawn on the screen goes as its PNG (the API takes `data:image/png;base64,…`, at most 200,000 characters); none
 * drawn, the typed name stands for it.
 */

export function handBackSignature(draft: { returnedTo: string; signerName: string; drawn: { png: string; strokes: number } | null }): { signerName: string; png?: string; typed?: boolean } {
  const signerName = (draft.signerName || draft.returnedTo).trim();
  const png = draft.drawn && draft.drawn.strokes > 0 ? draft.drawn.png : "";
  if (png && png.startsWith("data:image/png;base64,") && png.length <= 200_000) return { signerName, png };
  return { signerName, typed: true };
}
