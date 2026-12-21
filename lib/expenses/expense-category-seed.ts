import { and, eq } from "drizzle-orm";
import { isUniqueViolation } from "@/lib/api/errors";
import { getDb } from "@/lib/pg/client";
import { ledgerAccounts } from "@/lib/pg/schema";
import { ensureSystemAccounts, nextFreeCode, systemAccount } from "@/lib/accounting/accounts";
import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/expenses/expense-category-defaults";

/**
 * Creates the default expense categories under `operating_expense` once: the
 * first time nothing sits under it. After that the chart is the business's (a
 * category renamed, deactivated or moved is never recreated). Safe to run
 * twice at once: a code taken meanwhile moves to the next free one.
 *
 * Kept free of `server-only` (like lib/accounting/accounts.ts): the install
 * defaults and `pnpm db:seed` (plain tsx) call it.
 */
export async function ensureExpenseCategories(): Promise<{ created: number }> {
  await ensureSystemAccounts();
  const db = getDb();
  const parent = await systemAccount("operating_expense");
  const parentId = parent.id;
  const [child] = await db.select({ id: ledgerAccounts._id }).from(ledgerAccounts).where(eq(ledgerAccounts.parentId, parentId)).limit(1);
  if (child) return { created: 0 };
  const taken = new Set((await db.select({ code: ledgerAccounts.code }).from(ledgerAccounts)).map((row) => row.code));
  let created = 0;
  for (const entry of DEFAULT_EXPENSE_CATEGORIES) {
    let code = taken.has(entry.code) ? nextFreeCode(entry.code, taken) : entry.code;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await db.insert(ledgerAccounts).values({ code, name: entry.name, type: "expense", subtype: "operating_expense", parentId, isSystem: false, isActive: true });
        taken.add(code);
        created += 1;
        break;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        // Another process seeded this one meanwhile, or took the code.
        const [seeded] = await db
          .select({ id: ledgerAccounts._id })
          .from(ledgerAccounts)
          .where(and(eq(ledgerAccounts.parentId, parentId), eq(ledgerAccounts.name, entry.name)))
          .limit(1);
        if (seeded) break;
        taken.add(code);
        code = nextFreeCode(code, taken);
      }
    }
  }
  return { created };
}
