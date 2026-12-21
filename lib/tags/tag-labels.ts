import { NotFoundError, ValidationError } from "../api/errors";
import { isValidId } from "../ids";
import { MAX_LABELS_PER_PRINT, TAG_LABEL_FORMATS, tagLabelOf, type TagLabel, type TagLabelFormat } from "./tag-rules";
import { markTagsPrinted, tagsByIds, type TagActor } from "./tags";

/**
 * BT Wave 1 Lane S (D-778): a tag's label, barcode and QR, one or many at once, through the existing print path
 * (core/printing/print-jobs.ts): a `label` job (template `tag`) announced to the branch's printer devices or to one printer.
 * The labels' lines are answered too, so the back office can draw and print them in the browser when no printer device is
 * paired. Each tag printed counts a print and writes a `printed` event. A reprint is the same call again.
 */

export interface TagLabelPrintInput {
  tagIds: readonly string[];
  format?: TagLabelFormat;
  copies?: number;
  size?: string | null;
  /** Queue a print job at this branch (its printers), or to `targetDeviceId`; neither: only the labels are answered. */
  locationId?: string | null;
  targetDeviceId?: string | null;
}

export interface TagLabelPrintResult {
  labels: TagLabel[];
  format: TagLabelFormat;
  copies: number;
  printJobId: string | null;
}

export async function printTagLabels(input: TagLabelPrintInput, actor: TagActor): Promise<TagLabelPrintResult> {
  const format: TagLabelFormat = input.format && TAG_LABEL_FORMATS.includes(input.format) ? input.format : "both";
  const copies = Math.min(Math.max(Math.trunc(input.copies ?? 1) || 1, 1), 10);
  if (input.tagIds.length === 0) throw new ValidationError({ tagIds: ["Choose the tags to print"] });
  if (input.tagIds.length * copies > MAX_LABELS_PER_PRINT) throw new ValidationError({ tagIds: [`At most ${MAX_LABELS_PER_PRINT} labels at once`] });
  const found = await tagsByIds(input.tagIds);
  if (found.length === 0) throw new NotFoundError("Tag");
  const labels = found.map((tag) => tagLabelOf(tag, format));
  // BT port wave 6: Posify prints in the browser (the label sheet); posmic's print job to a branch's printer device is left
  // out, so there is no job and `targetDeviceId` is ignored.
  const printJobId: string | null = null;
  const locationId = input.locationId && isValidId(input.locationId) ? input.locationId.toLowerCase() : null;
  await markTagsPrinted(
    found.map((tag) => tag.id),
    printJobId,
    actor,
    locationId,
  );
  return { labels, format, copies, printJobId };
}
