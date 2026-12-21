import * as z from "zod";
import { EMPLOYMENT_TYPES, TAX_DECLARATION_KINDS } from "@/lib/hr/hr-values";
import { TAX_LIMITS } from "@/lib/hr/tax-rules";

/**
 * Request shapes of income tax (docs/HRM2_PLAN.md §4.7; lib/hr/tax.ts):
 * tax years with their slabs and rules, a year's file imported, and what an
 * employee declares. The service checks the year as a whole
 * (`taxYearProblems`, lib/hr/tax-rules.ts). Client-safe.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const amount = z.number().finite("Must be a number").min(0, "Cannot be negative").max(TAX_LIMITS.amount);
const percent = z.number().finite("Must be a number").min(0, "From 0").max(100, "Up to 100");

export const TaxSlabSchema = z.object({ upTo: amount.nullable(), rate: percent });

export const TaxRulesSchema = z.object({
  exemption: z.object({ percentOfIncome: percent, cap: amount.nullable() }).nullish(),
  rebate: z.object({ percentOfInvestment: percent, capPercentOfTaxable: percent.nullable(), capAmount: amount.nullable() }).nullish(),
  minimumTax: amount.nullish(),
  exemptEmploymentTypes: z.array(z.enum(EMPLOYMENT_TYPES)).max(EMPLOYMENT_TYPES.length).optional(),
});

export const TaxYearSchema = z.object({
  name: z.string().trim().max(TAX_LIMITS.name).pipe(z.string().min(1, "Name the tax year")),
  fromDay: day,
  toDay: day,
  slabs: z.array(TaxSlabSchema).min(1, "Add at least one slab").max(TAX_LIMITS.slabs),
  rules: TaxRulesSchema.default({}),
});

export const TaxYearPatchSchema = TaxYearSchema.partial();

export const TaxYearStatusSchema = z.object({ status: z.enum(["active", "closed"]) });

/** A year's file, as exported: checked in full by `parseTaxYearFile`. */
export const TaxYearImportSchema = z.object({ file: z.record(z.string(), z.unknown()) });

export const TaxDeclarationSchema = z.object({
  taxYearId: recordId,
  kind: z.enum(TAX_DECLARATION_KINDS),
  name: z.string().trim().max(TAX_LIMITS.declarationName).pipe(z.string().min(1, "Say what it is")),
  amount,
});

export const TaxDeclarationPatchSchema = TaxDeclarationSchema.omit({ taxYearId: true }).partial();

export const TaxYearQuerySchema = z.object({ yearId: recordId.optional() });

export const TaxCertificateQuerySchema = z.object({ yearId: recordId.optional(), locale: z.string().max(10).optional() });
