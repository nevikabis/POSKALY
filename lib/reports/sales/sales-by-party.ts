import "server-only";

import { defineReport, NoParams } from "@/lib/reports/report-module";
import { customerNames, locationNames, registerNames, userNames } from "@/lib/reports/report-names";
import { averageSale } from "@/lib/reports/sales/sale-facts";
import { salesTable } from "@/lib/reports/sales/sales-table";

/**
 * Who bought, who sold and where: by customer (walk-ins on one row), by the
 * operator who rang the sale up (the switched-in cashier, D-E14) — a return
 * counts against whoever took it back —, by register (a back-office invoice
 * has none) and by branch.
 */

export const salesByCustomer = defineReport({
  key: "sales-by-customer",
  params: NoParams,
  run: (input, viewer, clock) =>
    salesTable(
      {
        key: "sales-by-customer",
        group: "customer",
        labelColumns: [
          { key: "customer", kind: "text" },
          { key: "phone", kind: "text" },
        ],
        label: async (rows) => {
          const names = await customerNames(rows.map((row) => row.key));
          return (row) => {
            if (!row.key) return { cells: { customer: "reports.values.walkIn", phone: "" }, translate: ["customer"] };
            const customer = names.get(String(row.key));
            return { cells: { customer: customer?.name ?? "", phone: customer?.phone ?? "" }, href: `/customers/${row.key}` };
          };
        },
      },
      input,
      viewer,
      clock,
    ),
});

export const salesByStaff = defineReport({
  key: "sales-by-staff",
  params: NoParams,
  run: (input, viewer, clock) =>
    salesTable(
      {
        key: "sales-by-staff",
        group: "staff",
        labelColumns: [{ key: "staff", kind: "text" }],
        label: async (rows) => {
          const names = await userNames(rows.map((row) => row.key));
          return (row) => ({ cells: { staff: names.get(String(row.key)) ?? "" } });
        },
        extraColumns: [{ key: "average", kind: "money" }],
        extraCells: (row) => ({ average: averageSale(row, clock.currency) }),
        notes: [{ key: "reports.notes.staff" }],
      },
      input,
      viewer,
      clock,
    ),
});

export const salesByRegister = defineReport({
  key: "sales-by-register",
  params: NoParams,
  run: (input, viewer, clock) =>
    salesTable(
      {
        key: "sales-by-register",
        group: "register",
        labelColumns: [{ key: "register", kind: "text" }],
        label: async (rows) => {
          const names = await registerNames(rows.map((row) => row.key));
          return (row) =>
            row.key
              ? { cells: { register: names.get(String(row.key)) ?? "" } }
              : { cells: { register: "reports.values.backOffice" }, translate: ["register"] };
        },
        // G13: a return counts where it was taken, which is not always where the sale was rung up.
        notes: [{ key: "reports.notes.registers" }],
      },
      input,
      viewer,
      clock,
    ),
});

export const salesByBranch = defineReport({
  key: "sales-by-branch",
  params: NoParams,
  run: (input, viewer, clock) =>
    salesTable(
      {
        key: "sales-by-branch",
        group: "branch",
        labelColumns: [{ key: "branch", kind: "text" }],
        label: async (rows) => {
          const names = await locationNames(rows.map((row) => row.key));
          return (row) => ({ cells: { branch: names.get(String(row.key)) ?? "" } });
        },
      },
      input,
      viewer,
      clock,
    ),
});
