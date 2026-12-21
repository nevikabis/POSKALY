import { applyFieldRules, type FieldRule } from "@/lib/access/field-rules";
import { ValidationError } from "@/lib/api/errors";
import { POSTED_STATUSES } from "@/lib/accounting/money-methods";
import {
  GOODS_RECEIPT_BILLING_STATUSES,
  PURCHASE_ORDER_EVENT_TYPES,
  PURCHASE_ORDER_STATUSES,
  PURCHASE_RETURN_REASONS,
  SUPPLIER_BILL_KINDS,
  SUPPLIER_BILL_LINE_KINDS,
  SUPPLIER_BILL_STATUSES,
} from "@/lib/purchasing/purchase-statuses";
import type {
  GoodsReceiptRecord,
  PurchaseOrderRecord,
  PurchaseReturnRecord,
  SupplierBillRecord,
  SupplierPaymentRecord,
} from "@/lib/purchasing/purchase-records";

/**
 * What the MongoDB schemas of the purchasing documents did to a new document
 * on its way in (models/purchase-order.model.ts, goods-receipt.model.ts,
 * supplier-bill.model.ts, supplier-payment.model.ts, purchase-return.model.ts
 * and their shared purchase-schemas.ts), for the services that write the
 * tables: the setters (trim, upper case) and the validators, with the same
 * messages, sub-documents and lines by their paths (`lines.0.quantity`). A
 * refusal is the 400 a Mongoose `ValidationError` was, every failing path
 * named.
 *
 * Mongoose ran them when a document was created only (no update here ran
 * validators), so only the creates call these. The routes check the same
 * bounds first (zod) and the services build what they write, so these answer
 * a caller that skipped both, as the schemas did. The enums and the required
 * columns are the tables' own as well (CHECK, NOT NULL).
 */

type Rules = Readonly<Record<string, FieldRule>>;

interface Shape {
  rules: Rules;
  /** Sub-documents, or arrays of them (`many`), with the message for an empty one where the schema had it. */
  children?: Readonly<Record<string, { shape: Shape; many?: boolean; nonEmpty?: string }>>;
  /** A rule over several fields of the same sub-document. */
  extra?: (values: Record<string, unknown>) => Record<string, string[]>;
}

const text = (maxlength: number): FieldRule => ({ trim: true, maxlength });
const required = (rule: FieldRule = {}): FieldRule => ({ ...rule, required: true });
const atLeastZero: FieldRule = { min: 0 };
const positive = (message: string): FieldRule => ({ required: true, min: [0.000001, message] });

const ACTOR: Shape = { rules: { name: text(120) } };
const UNIT: Shape = { rules: { name: text(60), symbol: text(20), decimals: { min: 0, max: 6 } } };
const TAX_COMPONENT: Shape = {
  rules: { rateId: required(), name: required(text(120)), code: text(40), rate: required(atLeastZero), taxable: required(), tax: required() },
};
const TAX: Shape = { rules: { groupName: text(120), rate: atLeastZero, tax: atLeastZero }, children: { components: { shape: TAX_COMPONENT, many: true } } };

/** A line's item, as every purchasing line names it. */
const ITEM: Rules = { productId: required(), productName: required(text(200)), variantName: text(200), sku: { ...text(80), uppercase: true } };

/** What every purchasing document carries at its top. */
const DOCUMENT: Rules = {
  number: required({ trim: true }),
  supplierId: required(),
  supplierName: required(text(200)),
  locationId: required(),
  currency: required({ ...text(3), uppercase: true }),
  note: text(2000),
  requestKey: text(200),
};

const REFUND: Shape = {
  rules: {
    amount: positive("A refund brings something back"),
    at: required(),
    accountId: required(),
    method: text(60),
    reference: text(120),
    note: text(2000),
    key: text(200),
  },
  children: { by: { shape: ACTOR } },
};

const ORDER: Shape = {
  rules: {
    ...DOCUMENT,
    status: { enum: PURCHASE_ORDER_STATUSES },
    orderDate: required(),
    subtotal: atLeastZero,
    taxTotal: atLeastZero,
    total: atLeastZero,
    supplierReference: text(120),
  },
  children: {
    lines: {
      many: true,
      nonEmpty: "An order needs at least one line",
      shape: {
        rules: {
          ...ITEM,
          quantity: positive("An order line asks for at least some units"),
          unitCost: required({ min: [0, "A unit cost cannot be negative"] }),
          receivedQuantity: atLeastZero,
        },
        children: { unit: { shape: UNIT }, tax: { shape: TAX } },
      },
    },
    events: {
      many: true,
      shape: {
        rules: { type: required({ enum: PURCHASE_ORDER_EVENT_TYPES }), at: required(), note: text(2000), goodsReceiptNumber: text(40) },
        children: { actor: { shape: ACTOR } },
      },
    },
    createdBy: { shape: ACTOR },
    sentBy: { shape: ACTOR },
  },
};

const RECEIPT: Shape = {
  rules: {
    ...DOCUMENT,
    purchaseOrderNumber: text(40),
    receivedAt: required(),
    totalValue: atLeastZero,
    billingStatus: { enum: GOODS_RECEIPT_BILLING_STATUSES },
    supplierReference: text(120),
    status: { enum: POSTED_STATUSES },
    reversalReason: text(500),
    reversedStockValue: atLeastZero,
  },
  children: {
    lines: {
      many: true,
      nonEmpty: "A goods receipt needs at least one line",
      shape: {
        rules: {
          ...ITEM,
          quantity: positive("A receipt line brings in at least some units"),
          unitCost: required({ min: [0, "A unit cost cannot be negative"] }),
          billedQuantity: atLeastZero,
          returnedQuantity: atLeastZero,
          batchNumber: { ...text(60), uppercase: true },
          expiryDate: { match: /^\d{4}-\d{2}-\d{2}$/ },
          manufacturedDate: { match: /^\d{4}-\d{2}-\d{2}$/ },
          reversedUnitCost: atLeastZero,
        },
        children: { unit: { shape: UNIT } },
      },
    },
    createdBy: { shape: ACTOR },
    reversedBy: { shape: ACTOR },
  },
};

const BILL: Shape = {
  rules: {
    ...DOCUMENT,
    kind: required({ enum: SUPPLIER_BILL_KINDS }),
    supplierReference: text(120),
    supplierReferenceKey: text(120),
    billDate: required(),
    dueDate: required(),
    subtotal: atLeastZero,
    taxTotal: atLeastZero,
    total: atLeastZero,
    paidAmount: atLeastZero,
    creditedAmount: atLeastZero,
    dueAmount: atLeastZero,
    status: { enum: SUPPLIER_BILL_STATUSES },
    voidReason: text(500),
  },
  children: {
    lines: {
      many: true,
      nonEmpty: "A bill needs at least one line",
      shape: {
        rules: {
          kind: required({ enum: SUPPLIER_BILL_LINE_KINDS }),
          goodsReceiptNumber: text(40),
          description: required(text(300)),
          sku: { ...text(80), uppercase: true },
          quantity: positive("A bill line bills at least some units"),
          unitPrice: required({ min: [0, "A price cannot be negative"] }),
          receivedUnitCost: atLeastZero,
          taxable: required(atLeastZero),
          taxAmount: atLeastZero,
          total: required(atLeastZero),
          creditedQuantity: atLeastZero,
          creditedTaxable: atLeastZero,
          creditedTax: atLeastZero,
        },
        children: { tax: { shape: TAX } },
      },
    },
    byRate: { shape: TAX_COMPONENT, many: true },
    payments: {
      many: true,
      shape: { rules: { paymentId: required(), paymentNumber: required(text(40)), amount: required(atLeastZero), at: required() } },
    },
    credits: {
      many: true,
      shape: { rules: { purchaseReturnId: required(), purchaseReturnNumber: required(text(40)), amount: required(atLeastZero), at: required() } },
    },
    createdBy: { shape: ACTOR },
    voidedBy: { shape: ACTOR },
  },
};

const PAYMENT: Shape = {
  rules: {
    ...DOCUMENT,
    paidAt: required(),
    amount: positive("A payment pays something"),
    method: text(60),
    reference: text(120),
    allocatedAmount: atLeastZero,
    unallocatedAmount: atLeastZero,
    refundedAmount: atLeastZero,
    status: { enum: POSTED_STATUSES },
    reversalReason: text(500),
  },
  children: {
    allocations: {
      many: true,
      shape: {
        rules: { billNumber: required(text(40)), amount: positive("An allocation pays at least something"), at: required(), batch: text(200) },
        children: { by: { shape: ACTOR } },
        extra: (values): Record<string, string[]> => (values.billId || values.openingDueId ? {} : { billId: ["An allocation pays a bill or an opening due"] }),
      },
    },
    refunds: { shape: REFUND, many: true },
    createdBy: { shape: ACTOR },
    reversedBy: { shape: ACTOR },
  },
};

const RETURN: Shape = {
  rules: {
    ...DOCUMENT,
    goodsReceiptId: required(),
    goodsReceiptNumber: required(text(40)),
    returnedAt: required(),
    reason: required({ enum: PURCHASE_RETURN_REASONS }),
    totalValue: atLeastZero,
    unbilledValue: atLeastZero,
    billedTaxable: atLeastZero,
    billedTax: atLeastZero,
    payableCredit: atLeastZero,
    unappliedCredit: atLeastZero,
    refundedAmount: atLeastZero,
  },
  children: {
    lines: {
      many: true,
      nonEmpty: "A return needs at least one line",
      shape: {
        rules: {
          ...ITEM,
          goodsReceiptLineId: required(),
          quantity: positive("A return line sends back at least some units"),
          unitCost: required(atLeastZero),
          stockUnitCost: atLeastZero,
          fromUnbilledQuantity: atLeastZero,
          fromBilledQuantity: atLeastZero,
          unbilledValue: atLeastZero,
        },
        children: {
          unit: { shape: UNIT },
          billed: {
            many: true,
            shape: {
              rules: {
                billId: required(),
                billNumber: required(text(40)),
                billLineId: required(),
                quantity: required(atLeastZero),
                unitTaxable: required(atLeastZero),
                taxable: required(atLeastZero),
                tax: atLeastZero,
                total: required(atLeastZero),
              },
            },
          },
        },
      },
    },
    appliedToBills: {
      many: true,
      shape: {
        rules: { billId: required(), billNumber: required(text(40)), amount: required(atLeastZero), batch: text(200) },
        children: { by: { shape: ACTOR } },
      },
    },
    refunds: { shape: REFUND, many: true },
    createdBy: { shape: ACTOR },
  },
};

/** Applies `shape` to `values` in place, collecting every problem under its full path. */
function check(values: Record<string, unknown>, shape: Shape, prefix: string, problems: Record<string, string[]>): void {
  try {
    applyFieldRules(values, shape.rules, { requireAll: true });
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    for (const [path, messages] of Object.entries(error.errors)) problems[`${prefix}${path}`] = messages;
  }
  for (const [path, messages] of Object.entries(shape.extra?.(values) ?? {})) problems[`${prefix}${path}`] = messages;
  for (const [key, child] of Object.entries(shape.children ?? {})) {
    const value = values[key];
    if (child.many) {
      const items = Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
      if (child.nonEmpty && items.length === 0) problems[`${prefix}${key}`] = [child.nonEmpty];
      items.forEach((item, index) => check(item, child.shape, `${prefix}${key}.${index}.`, problems));
    } else if (value && typeof value === "object" && !(value instanceof Date)) {
      check(value as Record<string, unknown>, child.shape, `${prefix}${key}.`, problems);
    }
  }
}

function checkDocument(doc: object, shape: Shape): void {
  const problems: Record<string, string[]> = {};
  check(doc as Record<string, unknown>, shape, "", problems);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

/** A new purchase order, as its schema checked it on `create`. */
export const checkPurchaseOrder = (doc: Omit<PurchaseOrderRecord, "createdAt" | "updatedAt">) => checkDocument(doc, ORDER);
export const checkGoodsReceipt = (doc: Omit<GoodsReceiptRecord, "createdAt" | "updatedAt">) => checkDocument(doc, RECEIPT);
export const checkSupplierBill = (doc: Omit<SupplierBillRecord, "createdAt" | "updatedAt">) => checkDocument(doc, BILL);
export const checkSupplierPayment = (doc: Omit<SupplierPaymentRecord, "createdAt" | "updatedAt">) => checkDocument(doc, PAYMENT);
export const checkPurchaseReturn = (doc: Omit<PurchaseReturnRecord, "createdAt" | "updatedAt">) => checkDocument(doc, RETURN);
