/**
 * BT T3 Fashion (D-767): a reader's file or a pasted list (a keyboard-wedge pad types each EPC and Enter) as EPCs: one per
 * line, or separated by commas, semicolons or tabs. The server keeps each tag once.
 */
export function epcsOf(text: string): string[] {
  return text
    .split(/[\n\r,;\t]+/)
    .map((value) => value.trim())
    .filter(Boolean);
}
