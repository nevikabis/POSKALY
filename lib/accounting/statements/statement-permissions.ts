/**
 * Who may read the statements (BRIEF §11 G3, PLAN §3.3). The books' own
 * readers (`accounting.view`) and the people given finance reports
 * (`reports.finance`, R1's hub) read the statements; the tax report is also
 * open to `reports.tax`. Any one of them is enough. The books check reads
 * every branch's documents, so it stays with `accounting.view` and a person
 * who sees the whole business; posting a waiting entry needs
 * `accounting.journal`.
 *
 * Runtime-free: the nav, the pages and the routes read the same lists.
 */
export const STATEMENT_PERMISSIONS = {
  statements: ["accounting.view", "reports.finance"],
  taxReport: ["accounting.view", "reports.tax"],
  reliability: "accounting.view",
  reliabilityRepair: "accounting.journal",
  // Every customer's dues at once: the finance readers', as the dashboard's
  // dues card (R1 decision 6). Taking a payment (`sales.receipt`) opens one
  // customer's dues at the till or on the receipt form, not the whole list.
  receivablesAging: ["accounting.view", "reports.finance"],
  // G2's readers as files: G2's own keys (its JSON routes'), and the finance reports' for the aging.
  payablesAging: ["accounting.view", "purchasing.pay", "reports.finance"],
  customerStatement: ["accounting.view", "sales.receipt"],
  supplierStatement: ["accounting.view", "purchasing.view"],
} as const satisfies Record<string, string | readonly string[]>;
