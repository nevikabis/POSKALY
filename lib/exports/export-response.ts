import "server-only";

import { ServiceUnavailableError } from "@/lib/api/errors";
import { csvFromDocument, csvResponse } from "@/lib/exports/csv";
import { printHtmlToPdf, PdfUnavailableError } from "@/lib/exports/chrome-pdf";
import { reportHtml } from "@/lib/exports/report-html";
import { safeFilename, type ExportFormat, type ReportDocument } from "@/lib/exports/report-document";

/**
 * A report document as the file a route answers with: the seam every report
 * route uses (G3's statements and tax report; R1's reports; G2's statements
 * and aging). Build the document from the same result the screen renders,
 * then:
 *
 *   return exportReport(doc, query.format);   // "csv" | "pdf"
 *
 * CSV is always available. PDF needs Chrome on the server (chrome-pdf.ts);
 * without one it throws a 503 (`PDF_UNAVAILABLE`) the route's handler
 * answers with, a sentence the screen can show, and the printable page in
 * `details.printHtml` for the screen to print in the reader's browser
 * (lib/exports/print-in-browser.ts).
 */
export async function exportReport(doc: ReportDocument, format: ExportFormat, { landscape = false }: { landscape?: boolean } = {}): Promise<Response> {
  const name = safeFilename(doc.filename);
  if (format === "csv") return csvResponse(`${name}.csv`, csvFromDocument(doc));
  try {
    const pdf = await printHtmlToPdf(reportHtml(doc), {
      landscape,
      direction: doc.direction,
      footerText: [doc.business, doc.title].filter(Boolean).join(" · "),
    });
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${name}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof PdfUnavailableError) {
      // The page Chrome would have printed goes with the refusal: the reader's
      // browser prints it instead, and its "Save as PDF" makes the file.
      const refusal = new ServiceUnavailableError(error.message, undefined, "PDF_UNAVAILABLE");
      refusal.details = { printHtml: reportHtml(doc, { landscape }) };
      throw refusal;
    }
    throw error;
  }
}
