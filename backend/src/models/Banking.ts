import { Schema, model } from 'mongoose';
import { softDeletePlugin } from '../utils/softDeletePlugin';

const ref = (to: string, extra: object = {}) => ({ type: Schema.Types.ObjectId, ref: to, ...extra });
const org = { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true };

/** One line from a bank statement (imported or typed in). `amount` is signed: money in is positive, money out negative. */
const bankTxnSchema = new Schema(
  {
    organizationId: org,
    bankAccountId: ref('BankAccount', { required: true, index: true }),
    date: { type: Date, required: true, index: true },
    description: { type: String, default: '', maxlength: 500 },
    reference: { type: String, maxlength: 120 },
    amount: { type: Number, required: true },
    balance: { type: Number }, // running balance printed on the statement, when the file has one
    source: { type: String, enum: ['import', 'manual'], default: 'import' },
    batchId: { type: String, index: true },
    fingerprint: { type: String, index: true },
    status: { type: String, enum: ['unmatched', 'matched', 'categorized', 'excluded'], default: 'unmatched', index: true },
    matchedJournalId: ref('Journal'), matchedJournalNo: String, // matched to an existing ledger entry
    postedJournalId: ref('Journal'), postedJournalNo: String, // journal this transaction created when categorised
    categoryAccountId: ref('Account'), categoryName: String,
    matchedBy: { type: String, enum: ['auto', 'manual', 'rule'] },
    suggestedAccountId: ref('Account'), suggestedRuleId: ref('BankRule'), suggestedRuleName: String,
    reconciliationId: ref('BankReconciliation', { index: true }), reconciledAt: Date,
    excludeReason: String,
    createdById: ref('User'),
  },
  { timestamps: true }
);
bankTxnSchema.index({ organizationId: 1, bankAccountId: 1, date: -1 });
bankTxnSchema.plugin(softDeletePlugin);
export const BankTransaction = model('BankTransaction', bankTxnSchema);

/** "If a statement line looks like this, book it to that account." Suggests by default; posts by itself only when autoPost is on. */
const bankRuleSchema = new Schema(
  {
    organizationId: org,
    name: { type: String, required: true, maxlength: 120 },
    bankAccountId: ref('BankAccount'), // blank = every bank account
    direction: { type: String, enum: ['in', 'out', 'any'], default: 'any' },
    contains: { type: [String], default: [] }, // any of these words in the description or reference
    amountMin: { type: Number }, amountMax: { type: Number },
    accountId: ref('Account', { required: true }),
    memo: { type: String, maxlength: 200 },
    autoPost: { type: Boolean, default: false },
    priority: { type: Number, default: 100 },
    active: { type: Boolean, default: true },
    timesApplied: { type: Number, default: 0 },
    createdById: ref('User'),
  },
  { timestamps: true }
);
bankRuleSchema.plugin(softDeletePlugin);
export const BankRule = model('BankRule', bankRuleSchema);

/** A completed reconciliation: the statement's closing balance agreed to the cleared transactions. */
const reconSchema = new Schema(
  {
    organizationId: org,
    bankAccountId: ref('BankAccount', { required: true, index: true }),
    statementDate: { type: Date, required: true },
    openingBalance: { type: Number, required: true },
    statementEndingBalance: { type: Number, required: true },
    clearedNet: { type: Number, required: true },
    count: { type: Number, default: 0 },
    status: { type: String, enum: ['completed', 'undone'], default: 'completed', index: true },
    completedById: ref('User'), completedByName: String,
    undoneAt: Date, undoneById: ref('User'),
  },
  { timestamps: true }
);
export const BankReconciliation = model('BankReconciliation', reconSchema);
