import * as z from "zod";
import { component } from "./components";
import { IdSchema, InstantSchema } from "./common";

/** BT port wave 4: posmic's PDF render schema (packages/contracts/src/routes/pdfs.ts), for the contracts that name it. Posify renders no PDFs on the server: those routes are not served, and the pages print through the browser. */
export const PdfRenderSchema = component(
  "PdfRender",
  z.object({
    id: IdSchema,
    status: z.enum(["queued", "running", "ready", "failed"]),
    kind: z.string().describe("What was printed: `report:<key>`, `report`, `statement`, `receipt`."),
    filename: z.string().describe("The file's name, `.pdf` included."),
    sizeBytes: z.number().int().nullable().describe("The PDF's size once ready."),
    error: z.string().nullable().describe("Why it failed, when it did."),
    createdAt: InstantSchema,
    completedAt: InstantSchema.nullable(),
    expiresAt: InstantSchema.describe("A ready file is deleted then; a render still waiting reads `failed` from then."),
    fileUrl: z.string().nullable().describe("Where to fetch the file once `ready`; null before."),
  }),
  "A PDF the worker prints for the person who asked for it.",
);
