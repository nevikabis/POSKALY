import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { idPk, table, idRef, timestamps } from "../columns";

/**
 * CG-AF (CG-45, D-498): cost centres, the books' second dimension beside the branch.
 *
 * A cost centre is a department or an activity (the kitchen, the bar, deliveries, the head office) the
 * business wants its income and expenses read by. A journal line on an income or expense account may
 * name one (`journal_lines.cost_centre_id`); the profit and loss by cost centre groups on it. A cost
 * centre may sit under another (a simple tree, for reading; the figures are never rolled up by the
 * database). Never deleted, since journal lines name them: one no longer wanted is deactivated, which
 * takes it out of the pickers and refuses it on new entries typed by hand.
 */
export const costCentres = table(
  "cost_centres",
  {
    _id: idPk(),
    code: varchar({ length: 20 }).notNull(),
    name: varchar({ length: 120 }).notNull(),
    /** The cost centre it sits under; none at the top. */
    parentId: idRef(),
    isActive: boolean().notNull().default(true),
    description: varchar({ length: 500 }),
    createdByUserId: idRef(),
    createdByName: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("cost_centres_code_key").on(t.code),
    index("cost_centres_parent_id_idx").on(t.parentId).where(sql`${t.parentId} is not null`),
    check("cost_centres_parent_check", sql`${t.parentId} is null or ${t.parentId} <> ${t._id}`),
    foreignKey({ name: "cost_centres_parent_id_fkey", columns: [t.parentId], foreignColumns: [t._id] }),
  ],
);
