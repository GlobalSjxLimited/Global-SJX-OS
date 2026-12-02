import { Schema, model } from 'mongoose';

const ref = (to: string, extra: object = {}) => ({ type: Schema.Types.ObjectId, ref: to, ...extra });
const org = { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true };

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
/** Sub-types give reports and pickers something to group by (Zoho calls these "account types"). */
export const ACCOUNT_SUBTYPES = [
  'cash', 'bank', 'receivable', 'other_current_asset', 'fixed_asset', 'accumulated_depreciation', 'other_asset',
  'payable', 'tax_payable', 'other_current_liability', 'long_term_liability',
  'equity', 'retained_earnings',
  'revenue', 'other_income', 'cost_of_sales', 'operating_expense', 'other_expense',
] as const;

/** Chart of accounts. `systemKey` marks the accounts the app posts to automatically; they can be renamed but not deleted. */
const accountSchema = new Schema(
  {
    organizationId: org,
    code: { type: String, required: true, trim: true, maxlength: 20 },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    type: { type: String, enum: ACCOUNT_TYPES, required: true, index: true },
    subtype: { type: String, enum: ACCOUNT_SUBTYPES, required: true },
    parentId: ref('Account'),
    description: { type: String, maxlength: 400 },
    currency: { type: String, default: 'NGN' },
    systemKey: { type: String, index: true },
    bankAccountId: ref('BankAccount'), // links a ledger account to a company bank account
    isSystem: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    createdById: ref('User'),
  },
  { timestamps: true }
);
accountSchema.index({ organizationId: 1, code: 1 }, { unique: true });
export const Account = model('Account', accountSchema);

const lineSchema = new Schema(
  {
    accountId: ref('Account', { required: true }),
    debit: { type: Number, default: 0, min: 0 },
    credit: { type: Number, default: 0, min: 0 },
    description: { type: String, maxlength: 300 },
    partyType: { type: String, enum: ['client', 'vendor', 'employee'] },
    partyId: { type: Schema.Types.ObjectId },
    partyName: { type: String, maxlength: 160 },
  },
  { _id: true }
);

/** A balanced set of debit and credit lines, always in the base currency (NGN). */
const journalSchema = new Schema(
  {
    organizationId: org,
    number: { type: String, required: true },
    date: { type: Date, required: true, index: true },
    memo: { type: String, maxlength: 500 },
    reference: { type: String, maxlength: 100 },
    status: { type: String, enum: ['draft', 'posted'], default: 'posted', index: true },
    lines: { type: [lineSchema], default: [] },
    total: { type: Number, default: 0 }, // sum of debits (= sum of credits)
    // Where it came from: a manual journal, or a document the app posted automatically
    sourceType: { type: String, enum: ['manual', 'invoice', 'invoice_payment', 'expense', 'opening_balance', 'credit_note', 'credit_note_refund', 'bill', 'bill_payment', 'vendor_credit', 'vendor_credit_refund', 'bank_transaction', 'adjustment'], default: 'manual', index: true },
    sourceId: { type: Schema.Types.ObjectId },
    sourceRef: { type: String },
    sourceKey: { type: String, index: true }, // makes automatic posting idempotent: one journal per key
    reversalOfId: ref('Journal'),
    reversedById: ref('Journal'),
    createdById: ref('User'),
    postedAt: { type: Date },
  },
  { timestamps: true }
);
journalSchema.index({ organizationId: 1, number: 1 }, { unique: true });
journalSchema.index({ organizationId: 1, sourceKey: 1 });
export const Journal = model('Journal', journalSchema);

/** One row per organisation: the lock date and fiscal-year start. */
const ledgerSettingSchema = new Schema(
  {
    organizationId: { ...org, unique: true },
    lockDate: { type: Date }, // nothing may be posted, reversed or deleted on or before this date
    lockReason: { type: String, maxlength: 200 },
    fiscalYearStartMonth: { type: Number, default: 1, min: 1, max: 12 },
    seededAt: { type: Date },
  },
  { timestamps: true }
);
export const LedgerSetting = model('LedgerSetting', ledgerSettingSchema);
