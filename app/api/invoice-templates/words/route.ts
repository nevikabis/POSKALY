import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { isTemplateLocale } from "@/lib/invoice-templates/types";
import { printWords } from "@/lib/invoice-templates/words-server";

/**
 * GET /api/invoice-templates/words?locale= — the words a template prints in a
 * language (D-P13): what the editor and the preview draw a design with when
 * its language changes. The locale files' own text; nothing private.
 */
export const GET = withApi(
  {
    auth: "user",
    permission: ["settings.receipt", "sales.view", "pos.access"],
    rateLimit: { action: "invoice-templates:words", preset: "lenient" },
  },
  async ({ request }) => {
    const locale = request.nextUrl.searchParams.get("locale");
    if (!isTemplateLocale(locale)) throw new ValidationError({ locale: ["Unknown language"] });
    return successResponse(printWords(locale));
  },
);
