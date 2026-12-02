import { Schema, model } from 'mongoose';
import { stampPlugin } from '../utils/stampPlugin';
import { softDeletePlugin } from '../utils/softDeletePlugin';
import { CURRENCIES, round2, round3 } from './Finance';

const ref = (to: string, extra: object = {}) => ({ type: Schema.Types.ObjectId, ref: to, ...extra });
const org = { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true };
const hist = [{ at: { type: Date, default: Date.now }, byId: ref('User'), byName: String, action: String, note: String }];

const lineSchema = new Schema({
  description: { type: String, required: true, maxlength: 400 },
  /** Expense category: decides which ledger account the cost is booked to (same list as expense claims). */
  category: { type: String, default: 'Other' },
  quantity: { type: Number, default: 1, min: 0 }, unitPrice: { type: Number, default: 0, min: 0 }, amount: { type: Number, default: 0 },
});

export const BILL_STATUSES = ['draft', 'pending_approval', 'approved', 'partially_paid', 'paid', 'void'] as const;

/** A supplier's invoice to us (Zoho "bill"). Posts DR expense + input VAT / CR accounts payable when approved. */
const billSchema = new Schema(
  {
    organizationId: org,
    billNo: { type: String, required: true },
    vendorBillNo: { type: String, maxlength: 100 }, // the supplier's own invoice number
    vendorId: ref('Vendor', { required: true, index: true }),
    purchaseOrderId: ref('PurchaseDoc'),
    issueDate: { type: Date, required: true },
    dueDate: { type: Date, required: true, index: true },
    currency: { type: String, enum: CURRENCIES, default: 'NGN' },
    exchangeRate: { type: Number, default: 1 },
    items: { type: [lineSchema], default: [] },
    subtotal: { type: Number, default: 0 },
    vatRate: { type: Number, default: 7.5 }, vatAmount: { type: Number, default: 0 },
    whtRate: { type: Number, default: 0 }, whtAmount: { type: Number, default: 0 }, // withheld from the supplier when we pay
    total: { type: Number, default: 0 }, // what the supplier invoiced, VAT included
    amountPaid: { type: Number, default: 0 }, // settled against the bill by payments, WHT withheld included
    creditTotal: { type: Number, default: 0 },
    balance: { type: Number, default: 0 },
    notes: { type: String, maxlength: 1500 },
    status: { type: String, enum: BILL_STATUSES, default: 'draft', index: true },
    payments: [{ amount: { type: Number, required: true }, whtDeducted: { type: Number, default: 0 }, paidOn: { type: Date, required: true }, method: { type: String, default: 'bank_transfer' }, bankAccountId: ref('BankAccount'), reference: String, byId: ref('User') }],
    creditsApplied: [{ creditId: ref('PurchaseDoc'), creditNo: String, amount: Number, appliedOn: { type: Date, default: Date.now }, byId: ref('User') }],
    createdById: ref('User'), approvedById: ref('User'), approvedAt: { type: Date }, paidAt: { type: Date },
    history: hist,
  },
  { timestamps: true }
);
billSchema.index({ organizationId: 1, billNo: 1 }, { unique: true });
billSchema.plugin(softDeletePlugin);
billSchema.plugin(stampPlugin);
export const Bill = model('Bill', billSchema);

export function computeBill(b: any) {
  const r = b.currency === 'NGN' ? round2 : round3;
  b.items.forEach((it: any) => (it.amount = r((it.quantity || 0) * (it.unitPrice || 0))));
  b.subtotal = r(b.items.reduce((s: number, it: any) => s + it.amount, 0));
  b.vatAmount = r((b.subtotal * (b.vatRate || 0)) / 100);
  b.whtAmount = r((b.subtotal * (b.whtRate || 0)) / 100);
  b.total = r(b.subtotal + b.vatAmount);
  b.amountPaid = r((b.payments || []).reduce((s: number, p: any) => s + p.amount, 0));
  b.creditTotal = r((b.creditsApplied || []).reduce((s: number, p: any) => s + p.amount, 0));
  b.balance = r(Math.max(b.total - b.amountPaid - b.creditTotal, 0));
}

export const PURCHASE_DOC_TYPES = ['purchase_order', 'vendor_credit'] as const;

/** Purchase orders and vendor credits share a shape, like SalesDoc does for the sales side. */
const purchaseDocSchema = new Schema(
  {
    organizationId: org,
    type: { type: String, enum: PURCHASE_DOC_TYPES, required: true, index: true },
    number: { type: String, required: true },
    vendorId: ref('Vendor', { required: true, index: true }),
    referenceNo: { type: String, maxlength: 100 },
    issueDate: { type: Date, required: true },
    expectedDate: { type: Date }, // PO delivery date
    currency: { type: String, enum: CURRENCIES, default: 'NGN' },
    exchangeRate: { type: Number, default: 1 },
    items: { type: [lineSchema], default: [] },
    subtotal: { type: Number, default: 0 },
    vatRate: { type: Number, default: 7.5 }, vatAmount: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    notes: { type: String, maxlength: 1500 },
    status: { type: String, enum: ['draft', 'approved', 'sent', 'received', 'billed', 'open', 'closed', 'void'], default: 'draft', index: true },
    createdById: ref('User'), approvedById: ref('User'), sentAt: { type: Date }, receivedAt: { type: Date },
    billId: ref('Bill'), billNo: String,
    // vendor credits only
    againstBillId: ref('Bill'), reason: { type: String, maxlength: 300 },
    applications: [{ billId: ref('Bill'), billNo: String, amount: Number, appliedOn: { type: Date, default: Date.now }, byId: ref('User') }],
    refunds: [{ amount: { type: Number, required: true }, date: { type: Date, required: true }, method: { type: String, default: 'bank_transfer' }, bankAccountId: ref('BankAccount'), reference: String, byId: ref('User') }],
    applied: { type: Number, default: 0 }, refunded: { type: Number, default: 0 }, unapplied: { type: Number, default: 0 },
    history: hist,
  },
  { timestamps: true }
);
purchaseDocSchema.index({ organizationId: 1, type: 1, number: 1 }, { unique: true });
purchaseDocSchema.plugin(softDeletePlugin);
purchaseDocSchema.plugin(stampPlugin);
export const PurchaseDoc = model('PurchaseDoc', purchaseDocSchema);

export function computePurchaseDoc(d: any) {
  const r = d.currency === 'NGN' ? round2 : round3;
  d.items.forEach((it: any) => (it.amount = r((it.quantity || 0) * (it.unitPrice || 0))));
  d.subtotal = r(d.items.reduce((s: number, it: any) => s + it.amount, 0));
  d.vatAmount = r((d.subtotal * (d.vatRate || 0)) / 100);
  d.total = r(d.subtotal + d.vatAmount);
  if (d.type === 'vendor_credit') {
    d.applied = r((d.applications || []).reduce((s: number, a: any) => s + a.amount, 0));
    d.refunded = r((d.refunds || []).reduce((s: number, a: any) => s + a.amount, 0));
    d.unapplied = r(Math.max(d.total - d.applied - d.refunded, 0));
  }
}
