import { Schema, model } from 'mongoose';
import { stampPlugin } from '../utils/stampPlugin';
import { softDeletePlugin } from '../utils/softDeletePlugin';
import { CURRENCIES, round2, round3 } from './Finance';

const ref = (to: string, extra: object = {}) => ({ type: Schema.Types.ObjectId, ref: to, ...extra });
const org = { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true };

export const SALES_DOC_TYPES = ['estimate', 'sales_order', 'credit_note'] as const;
export type SalesDocType = (typeof SALES_DOC_TYPES)[number];

const itemSchema = new Schema({ description: { type: String, required: true, maxlength: 400 }, quantity: { type: Number, default: 1, min: 0 }, unitFee: { type: Number, default: 0, min: 0 }, amount: { type: Number, default: 0 } });

/** One collection for the three sales documents that share the same shape: estimates (quotes), sales orders and credit notes. */
const salesDocSchema = new Schema(
  {
    organizationId: org,
    type: { type: String, enum: SALES_DOC_TYPES, required: true, index: true },
    number: { type: String, required: true },
    clientId: ref('Client', { required: true, index: true }),
    referenceNo: { type: String, maxlength: 100 },
    subject: { type: String, maxlength: 200 },
    issueDate: { type: Date, required: true },
    expiryDate: { type: Date }, // estimate: valid until · sales order: expected delivery
    currency: { type: String, enum: CURRENCIES, default: 'NGN' },
    exchangeRate: { type: Number, default: 1 },
    items: { type: [itemSchema], default: [] },
    subtotal: { type: Number, default: 0 },
    vatRate: { type: Number, default: 7.5 },
    vatAmount: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    notes: { type: String, maxlength: 1500 },
    terms: { type: String, maxlength: 1500 },
    status: { type: String, enum: ['draft', 'sent', 'accepted', 'declined', 'expired', 'invoiced', 'open', 'closed', 'void'], default: 'draft', index: true },
    createdById: ref('User'),
    approvedById: ref('User'),
    sentAt: { type: Date },
    // links between documents
    estimateId: ref('SalesDoc'),
    salesOrderId: ref('SalesDoc'),
    invoiceId: ref('Invoice'),
    invoiceNo: { type: String },
    // credit notes only
    againstInvoiceId: ref('Invoice'),
    reason: { type: String, maxlength: 300 },
    applications: [{ invoiceId: ref('Invoice'), invoiceNo: String, amount: Number, appliedOn: { type: Date, default: Date.now }, byId: ref('User') }],
    refunds: [{ amount: { type: Number, required: true }, date: { type: Date, required: true }, method: { type: String, enum: ['bank_transfer', 'cash', 'cheque', 'other'], default: 'bank_transfer' }, bankAccountId: ref('BankAccount'), reference: String, byId: ref('User') }],
    applied: { type: Number, default: 0 },
    refunded: { type: Number, default: 0 },
    unapplied: { type: Number, default: 0 }, // credit still available: total − applied − refunded
    history: [{ at: { type: Date, default: Date.now }, byId: ref('User'), byName: String, action: String, note: String }],
  },
  { timestamps: true }
);
salesDocSchema.index({ organizationId: 1, type: 1, number: 1 }, { unique: true });
salesDocSchema.plugin(softDeletePlugin);
salesDocSchema.plugin(stampPlugin);
export const SalesDoc = model('SalesDoc', salesDocSchema);

export function computeSalesDoc(d: any) {
  const r = d.currency === 'NGN' ? round2 : round3;
  d.items.forEach((it: any) => (it.amount = r((it.quantity || 0) * (it.unitFee || 0))));
  d.subtotal = r(d.items.reduce((s: number, it: any) => s + it.amount, 0));
  d.vatAmount = r((d.subtotal * (d.vatRate || 0)) / 100);
  d.total = r(d.subtotal + d.vatAmount);
  if (d.type === 'credit_note') {
    d.applied = r((d.applications || []).reduce((s: number, a: any) => s + a.amount, 0));
    d.refunded = r((d.refunds || []).reduce((s: number, a: any) => s + a.amount, 0));
    d.unapplied = r(Math.max(d.total - d.applied - d.refunded, 0));
  }
}

/** A template that raises a draft invoice on a schedule (Zoho "recurring invoices"). */
const recurringSchema = new Schema(
  {
    organizationId: org,
    name: { type: String, required: true, maxlength: 120 },
    clientId: ref('Client', { required: true, index: true }),
    bankAccountId: ref('BankAccount', { required: true }),
    invoiceType: { type: String, default: 'Managed Services' },
    items: { type: [itemSchema], default: [] },
    currency: { type: String, enum: CURRENCIES, default: 'NGN' },
    vatRate: { type: Number, default: 7.5 },
    whtRate: { type: Number, default: 0 },
    notes: { type: String, maxlength: 1500 },
    termsDays: { type: Number, default: 30 },
    frequency: { type: String, enum: ['weekly', 'monthly', 'quarterly', 'yearly'], required: true },
    interval: { type: Number, default: 1, min: 1, max: 24 }, // every N weeks / months …
    startDate: { type: Date, required: true },
    endDate: { type: Date },
    maxRuns: { type: Number },
    nextRunAt: { type: Date, index: true },
    lastRunAt: { type: Date },
    runCount: { type: Number, default: 0 },
    autoSubmit: { type: Boolean, default: false }, // send each draft straight to approval
    status: { type: String, enum: ['active', 'stopped', 'completed'], default: 'active', index: true },
    lastError: { type: String },
    createdById: ref('User'),
  },
  { timestamps: true }
);
recurringSchema.plugin(softDeletePlugin);
export const RecurringInvoice = model('RecurringInvoice', recurringSchema);
