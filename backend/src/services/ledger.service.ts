import { Types } from 'mongoose';
import { Account, Journal, LedgerSetting, AccountType } from '../models/Ledger';
import { nextNumber } from '../models/Access';
import { ApiError } from '../utils/ApiError';
import { round2 } from '../models/Finance';

export const BASE_CURRENCY = 'NGN';
function endOfDay(d: Date) { const x = new Date(d); x.setUTCHours(23, 59, 59, 999); return x; }
function startOfDay(d: Date) { const x = new Date(d); x.setUTCHours(0, 0, 0, 0); return x; }

/** Starter chart for a Nigerian IT-services company. Codes follow the usual 1xxx assets … 6xxx expenses. */
interface Seed { code: string; name: string; type: AccountType; subtype: string; systemKey?: string; description?: string }
export const DEFAULT_CHART: Seed[] = [
  { code: '1000', name: 'Cash on Hand', type: 'asset', subtype: 'cash', systemKey: 'cash' },
  { code: '1010', name: 'Bank (default)', type: 'asset', subtype: 'bank', systemKey: 'bank_default', description: 'Used when a payment is not tied to a specific bank account' },
  { code: '1100', name: 'Accounts Receivable', type: 'asset', subtype: 'receivable', systemKey: 'ar' },
  { code: '1150', name: 'WHT Receivable (credit notes from clients)', type: 'asset', subtype: 'other_current_asset', systemKey: 'wht_receivable' },
  { code: '1200', name: 'Input VAT (recoverable)', type: 'asset', subtype: 'other_current_asset', systemKey: 'vat_input' },
  { code: '1300', name: 'Prepayments', type: 'asset', subtype: 'other_current_asset', systemKey: 'prepayments' },
  { code: '1400', name: 'Staff Advances', type: 'asset', subtype: 'other_current_asset', systemKey: 'staff_advances' },
  { code: '1500', name: 'Property, Plant & Equipment', type: 'asset', subtype: 'fixed_asset', systemKey: 'fixed_assets' },
  { code: '1590', name: 'Accumulated Depreciation', type: 'asset', subtype: 'accumulated_depreciation', systemKey: 'accum_depreciation' },
  { code: '2000', name: 'Accounts Payable', type: 'liability', subtype: 'payable', systemKey: 'ap' },
  { code: '2100', name: 'Output VAT Payable', type: 'liability', subtype: 'tax_payable', systemKey: 'vat_output' },
  { code: '2150', name: 'WHT Payable (deducted from suppliers)', type: 'liability', subtype: 'tax_payable', systemKey: 'wht_payable' },
  { code: '2200', name: 'Accrued Expenses', type: 'liability', subtype: 'other_current_liability', systemKey: 'accrued' },
  { code: '2300', name: 'Customer Advances & Credits', type: 'liability', subtype: 'other_current_liability', systemKey: 'customer_advances' },
  { code: '2400', name: 'Staff Reimbursements Payable', type: 'liability', subtype: 'other_current_liability', systemKey: 'staff_payable' },
  { code: '2500', name: 'Loans', type: 'liability', subtype: 'long_term_liability' },
  { code: '3000', name: 'Share Capital', type: 'equity', subtype: 'equity' },
  { code: '3100', name: 'Retained Earnings', type: 'equity', subtype: 'retained_earnings', systemKey: 'retained_earnings' },
  { code: '3900', name: 'Opening Balance Equity', type: 'equity', subtype: 'equity', systemKey: 'opening_equity' },
  { code: '4000', name: 'Service Revenue', type: 'income', subtype: 'revenue', systemKey: 'revenue_default' },
  { code: '4100', name: 'Other Income', type: 'income', subtype: 'other_income', systemKey: 'other_income' },
  { code: '4900', name: 'Foreign Exchange Gain', type: 'income', subtype: 'other_income', systemKey: 'fx_gain' },
  { code: '5000', name: 'Cost of Services', type: 'expense', subtype: 'cost_of_sales', systemKey: 'cogs' },
  { code: '6000', name: 'Salaries & Wages', type: 'expense', subtype: 'operating_expense', systemKey: 'salaries' },
  { code: '6010', name: 'Travel & Transport', type: 'expense', subtype: 'operating_expense' },
  { code: '6015', name: 'Accommodation', type: 'expense', subtype: 'operating_expense' },
  { code: '6020', name: 'Meals & Entertainment', type: 'expense', subtype: 'operating_expense' },
  { code: '6025', name: 'Office Supplies', type: 'expense', subtype: 'operating_expense' },
  { code: '6030', name: 'IT Equipment & Hardware', type: 'expense', subtype: 'operating_expense' },
  { code: '6035', name: 'Software & Subscriptions', type: 'expense', subtype: 'operating_expense' },
  { code: '6040', name: 'Cloud & Hosting', type: 'expense', subtype: 'operating_expense' },
  { code: '6045', name: 'Telecoms & Internet', type: 'expense', subtype: 'operating_expense' },
  { code: '6050', name: 'Training & Certification', type: 'expense', subtype: 'operating_expense' },
  { code: '6055', name: 'Professional Fees', type: 'expense', subtype: 'operating_expense' },
  { code: '6060', name: 'Marketing & Events', type: 'expense', subtype: 'operating_expense' },
  { code: '6065', name: 'Utilities & Rent', type: 'expense', subtype: 'operating_expense' },
  { code: '6070', name: 'Insurance', type: 'expense', subtype: 'operating_expense' },
  { code: '6075', name: 'Bank Charges', type: 'expense', subtype: 'operating_expense' },
  { code: '6080', name: 'Client Entertainment', type: 'expense', subtype: 'operating_expense' },
  { code: '6085', name: 'Maintenance & Repairs', type: 'expense', subtype: 'operating_expense' },
  { code: '6090', name: 'Security Services', type: 'expense', subtype: 'operating_expense' },
  { code: '6095', name: 'Taxes & Levies', type: 'expense', subtype: 'operating_expense' },
  { code: '6100', name: 'Depreciation', type: 'expense', subtype: 'operating_expense', systemKey: 'depreciation' },
  { code: '6200', name: 'Other Expenses', type: 'expense', subtype: 'other_expense', systemKey: 'expense_default' },
  { code: '6300', name: 'Bad Debts Written Off', type: 'expense', subtype: 'other_expense', systemKey: 'bad_debt' },
  { code: '6900', name: 'Foreign Exchange Loss', type: 'expense', subtype: 'other_expense', systemKey: 'fx_loss' },
];

/** Expense-claim category → account name in the default chart. Anything not listed goes to "Other Expenses". */
export const CATEGORY_ACCOUNT: Record<string, string> = {
  'Travel & Transport': '6010', Accommodation: '6015', 'Meals & Entertainment': '6020', 'Office Supplies': '6025', 'IT Equipment & Hardware': '6030',
  'Software & Subscriptions': '6035', 'Cloud & Hosting': '6040', 'Telecoms & Internet': '6045', 'Training & Certification': '6050', 'Professional Fees': '6055',
  'Marketing & Events': '6060', 'Utilities & Rent': '6065', Insurance: '6070', 'Bank Charges': '6075', 'Client Entertainment': '6080',
  'Maintenance & Repairs': '6085', 'Security Services': '6090', 'Taxes & Levies': '6095', Other: '6200',
};

const sid = (x: any) => String(x?._id || x);

/** Creates the starter chart the first time an organisation uses the ledger. Safe to call repeatedly. */
export async function ensureChart(orgId: string) {
  const setting = await LedgerSetting.findOne({ organizationId: orgId });
  if (setting?.seededAt) return;
  for (const a of DEFAULT_CHART) {
    const has = await Account.exists({ organizationId: orgId, code: a.code });
    if (!has) await Account.create({ organizationId: orgId, ...a, isSystem: !!a.systemKey });
  }
  await LedgerSetting.findOneAndUpdate({ organizationId: orgId }, { $set: { seededAt: new Date() } }, { upsert: true, setDefaultsOnInsert: true });
}

const accountCache = new Map<string, { at: number; id: string }>();
/** The account the app posts to for a system role (receivables, VAT, …). */
export async function systemAccount(orgId: string, key: string): Promise<string> {
  const ck = `${orgId}:${key}`; const hit = accountCache.get(ck);
  if (hit && Date.now() - hit.at < 30000) return hit.id;
  await ensureChart(orgId);
  let a: any = await Account.findOne({ organizationId: orgId, systemKey: key, isActive: true });
  if (!a) a = await Account.findOne({ organizationId: orgId, systemKey: key });
  if (!a) throw ApiError.conflict(`The ledger has no "${key}" account. Add one in Chart of Accounts.`);
  accountCache.set(ck, { at: Date.now(), id: String(a._id) });
  return String(a._id);
}

/** Ledger account for a company bank account — created on first use so each bank has its own balance. */
export async function bankLedgerAccount(orgId: string, bankAccountId?: any): Promise<string> {
  if (!bankAccountId) return systemAccount(orgId, 'bank_default');
  const found: any = await Account.findOne({ organizationId: orgId, bankAccountId });
  if (found) return String(found._id);
  const { BankAccount } = await import('../models/Finance');
  const b: any = await BankAccount.findOne({ _id: bankAccountId, organizationId: orgId }).select('bankName accountName accountLast4 currency');
  if (!b) return systemAccount(orgId, 'bank_default');
  await ensureChart(orgId);
  const used = (await Account.find({ organizationId: orgId, code: /^101\d$|^102\d$/ }).select('code').lean()).map((x: any) => x.code);
  let code = ''; for (let n = 11; n < 100; n++) { const c = `10${n}`; if (!used.includes(c) && !(await Account.exists({ organizationId: orgId, code: c }))) { code = c; break; } }
  if (!code) return systemAccount(orgId, 'bank_default');
  const acc = await Account.create({ organizationId: orgId, code, name: `${b.bankName} ····${b.accountLast4}`, type: 'asset', subtype: 'bank', bankAccountId, currency: b.currency || 'NGN', description: b.accountName });
  return String(acc._id);
}

export async function accountByCode(orgId: string, code: string) {
  await ensureChart(orgId);
  const a: any = await Account.findOne({ organizationId: orgId, code });
  return a ? String(a._id) : systemAccount(orgId, 'expense_default');
}

export interface LineIn { accountId: string; debit?: number; credit?: number; description?: string; partyType?: 'client' | 'vendor' | 'employee'; partyId?: any; partyName?: string }
export interface PostIn {
  organizationId: string; date: Date; memo?: string; reference?: string; lines: LineIn[]; createdById?: string; status?: 'draft' | 'posted';
  sourceType?: string; sourceId?: any; sourceRef?: string; sourceKey?: string; reversalOfId?: any;
}

export async function assertNotLocked(orgId: string, date: Date) {
  const s: any = await LedgerSetting.findOne({ organizationId: orgId });
  if (s?.lockDate && date.getTime() <= endOfDay(new Date(s.lockDate)).getTime()) throw ApiError.conflict(`Books are locked up to ${new Date(s.lockDate).toISOString().slice(0, 10)}${s.lockReason ? ` (${s.lockReason})` : ''}. Change the lock date to post on this date.`);
}

/** Checks a set of lines is a valid, balanced entry; returns them cleaned. */
export async function validateLines(orgId: string, lines: LineIn[]) {
  if (!Array.isArray(lines) || lines.length < 2) throw ApiError.badRequest('A journal needs at least two lines.');
  const clean = lines.map((l) => ({ ...l, debit: round2(Number(l.debit) || 0), credit: round2(Number(l.credit) || 0) }));
  for (const l of clean) {
    if (!Types.ObjectId.isValid(String(l.accountId))) throw ApiError.badRequest('Every line needs an account.');
    if (l.debit < 0 || l.credit < 0) throw ApiError.badRequest('Amounts cannot be negative.');
    if (l.debit > 0 && l.credit > 0) throw ApiError.badRequest('A line is either a debit or a credit, not both.');
    if (l.debit === 0 && l.credit === 0) throw ApiError.badRequest('Remove empty lines — every line needs an amount.');
  }
  const ids = Array.from(new Set(clean.map((l) => String(l.accountId))));
  const found = await Account.find({ organizationId: orgId, _id: { $in: ids } }).select('isActive name').lean();
  if (found.length !== ids.length) throw ApiError.badRequest('A line uses an account that does not exist.');
  const inactive = found.find((a: any) => !a.isActive); if (inactive) throw ApiError.badRequest(`Account "${(inactive as any).name}" is inactive.`);
  const dr = round2(clean.reduce((s, l) => s + l.debit!, 0)); const cr = round2(clean.reduce((s, l) => s + l.credit!, 0));
  if (Math.abs(dr - cr) > 0.005) throw ApiError.badRequest(`The journal is out of balance: debits ${dr.toFixed(2)} ≠ credits ${cr.toFixed(2)}.`);
  if (dr <= 0) throw ApiError.badRequest('The journal has no value.');
  return { lines: clean, total: dr };
}

/** Posts (or saves as draft) a journal. With a sourceKey it is idempotent: a second call returns the existing entry. */
export async function postJournal(d: PostIn) {
  if (d.sourceKey) { const ex = await Journal.findOne({ organizationId: d.organizationId, sourceKey: d.sourceKey }); if (ex) return ex; }
  const { lines, total } = await validateLines(d.organizationId, d.lines);
  const status = d.status || 'posted';
  if (status === 'posted') await assertNotLocked(d.organizationId, d.date);
  const number = await nextNumber(d.organizationId, 'JNL', { yearly: false, pad: 5 });
  return Journal.create({
    organizationId: d.organizationId, number, date: d.date, memo: d.memo, reference: d.reference, status, lines, total,
    sourceType: d.sourceType || 'manual', sourceId: d.sourceId, sourceRef: d.sourceRef, sourceKey: d.sourceKey, reversalOfId: d.reversalOfId,
    createdById: d.createdById, postedAt: status === 'posted' ? new Date() : undefined,
  });
}

/** Reverses a posted journal with a mirror entry; both stay on the books so the history is complete. */
export async function reverseJournal(orgId: string, journalId: string, opts: { date?: Date; by?: string; memo?: string } = {}) {
  const j: any = await Journal.findOne({ _id: journalId, organizationId: orgId });
  if (!j) throw ApiError.notFound('Journal not found');
  if (j.status !== 'posted') throw ApiError.conflict('Only posted journals can be reversed.');
  if (j.reversedById) throw ApiError.conflict('This journal has already been reversed.');
  if (j.reversalOfId) throw ApiError.conflict('A reversal entry cannot itself be reversed.');
  const date = opts.date || new Date();
  const rev = await postJournal({
    organizationId: orgId, date, memo: opts.memo || `Reversal of ${j.number}${j.memo ? ` — ${j.memo}` : ''}`, reference: j.number, createdById: opts.by,
    lines: j.lines.map((l: any) => ({ accountId: String(l.accountId), debit: l.credit, credit: l.debit, description: l.description, partyType: l.partyType, partyId: l.partyId, partyName: l.partyName })),
    sourceType: j.sourceType, sourceId: j.sourceId, sourceRef: j.sourceRef, reversalOfId: j._id,
  });
  j.reversedById = rev._id; await j.save();
  return rev;
}

/** Reverses every un-reversed journal posted for a document (e.g. when an invoice is voided). */
export async function reverseBySource(orgId: string, sourceKeyPrefix: string, by?: string) {
  const js = await Journal.find({ organizationId: orgId, sourceKey: new RegExp(`^${sourceKeyPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), status: 'posted', reversedById: { $exists: false }, reversalOfId: { $exists: false } });
  const out = [];
  for (const j of js) out.push(await reverseJournal(orgId, String(j._id), { by }));
  return out;
}

/* ------------------------------------------------ automatic posting ---- */
const rateOf = (doc: any) => (doc.currency && doc.currency !== BASE_CURRENCY ? Number(doc.exchangeRate) || 1 : 1);
const ngn = (amount: number, rate: number) => round2((amount || 0) * rate);

/** Invoice issued: receivable = revenue + output VAT, converted at the invoice's exchange rate. */
export async function postInvoice(inv: any, by?: string) {
  const orgId = String(inv.organizationId); const rate = rateOf(inv);
  const revenue = ngn(inv.subtotal, rate); const vat = ngn(inv.vatAmount, rate);
  if (revenue + vat <= 0) return null;
  const ar = await systemAccount(orgId, 'ar'); const rev = await systemAccount(orgId, 'revenue_default'); const vatAcc = await systemAccount(orgId, 'vat_output');
  const lines: LineIn[] = [{ accountId: ar, debit: round2(revenue + vat), description: inv.invoiceNo, partyType: 'client', partyId: inv.clientId }, { accountId: rev, credit: revenue, description: `${inv.invoiceType || 'Services'} — ${inv.invoiceNo}` }];
  if (vat > 0) lines.push({ accountId: vatAcc, credit: vat, description: `Output VAT ${inv.invoiceNo}` });
  return postJournal({ organizationId: orgId, date: inv.approvedAt || inv.issueDate || new Date(), memo: `Invoice ${inv.invoiceNo}${inv.currency !== BASE_CURRENCY ? ` (${inv.currency} @ ${rate})` : ''}`, reference: inv.invoiceNo, lines, createdById: by, sourceType: 'invoice', sourceId: inv._id, sourceRef: inv.invoiceNo, sourceKey: `invoice:${inv._id}` });
}

/** Payment on an invoice: cash into the bank, any WHT the client deducted into WHT receivable, receivable cleared. */
export async function postInvoicePayment(inv: any, pay: any, by?: string) {
  const orgId = String(inv.organizationId); const rate = rateOf(inv);
  const cash = ngn(pay.amount, rate); const wht = ngn(pay.whtDeducted, rate);
  if (cash + wht <= 0) return null;
  const ar = await systemAccount(orgId, 'ar');
  const bank = pay.method === 'cash' ? await systemAccount(orgId, 'cash') : await bankLedgerAccount(orgId, inv.bankAccountId);
  const lines: LineIn[] = [];
  if (cash > 0) lines.push({ accountId: bank, debit: cash, description: `${inv.invoiceNo} receipt${pay.reference ? ` ${pay.reference}` : ''}` });
  if (wht > 0) lines.push({ accountId: await systemAccount(orgId, 'wht_receivable'), debit: wht, description: `WHT deducted on ${inv.invoiceNo}` });
  lines.push({ accountId: ar, credit: round2(cash + wht), description: inv.invoiceNo, partyType: 'client', partyId: inv.clientId });
  return postJournal({ organizationId: orgId, date: new Date(pay.paidOn), memo: `Payment received — ${inv.invoiceNo}`, reference: pay.reference || inv.invoiceNo, lines, createdById: by, sourceType: 'invoice_payment', sourceId: inv._id, sourceRef: inv.invoiceNo, sourceKey: `invoice:${inv._id}:payment:${pay._id}` });
}

/** Credit note opened: the sale is reduced (revenue and output VAT) and the client is owed the amount (receivable credit). */
export async function postCreditNote(cn: any, by?: string) {
  const orgId = String(cn.organizationId); const rate = rateOf(cn);
  const revenue = ngn(cn.subtotal, rate); const vat = ngn(cn.vatAmount, rate);
  if (revenue + vat <= 0) return null;
  const lines: LineIn[] = [{ accountId: await systemAccount(orgId, 'revenue_default'), debit: revenue, description: `Credit note ${cn.number}` }];
  if (vat > 0) lines.push({ accountId: await systemAccount(orgId, 'vat_output'), debit: vat, description: `Output VAT reversed — ${cn.number}` });
  lines.push({ accountId: await systemAccount(orgId, 'ar'), credit: round2(revenue + vat), description: cn.number, partyType: 'client', partyId: cn.clientId });
  return postJournal({ organizationId: orgId, date: cn.issueDate || new Date(), memo: `Credit note ${cn.number}${cn.currency !== BASE_CURRENCY ? ` (${cn.currency} @ ${rate})` : ''}`, reference: cn.number, lines, createdById: by, sourceType: 'credit_note', sourceId: cn._id, sourceRef: cn.number, sourceKey: `creditnote:${cn._id}` });
}

/** Cash refunded to a client against a credit note. */
export async function postCreditNoteRefund(cn: any, refund: any, by?: string) {
  const orgId = String(cn.organizationId); const rate = rateOf(cn); const amt = ngn(refund.amount, rate);
  if (amt <= 0) return null;
  const bank = refund.method === 'cash' ? await systemAccount(orgId, 'cash') : await bankLedgerAccount(orgId, refund.bankAccountId);
  return postJournal({ organizationId: orgId, date: new Date(refund.date), memo: `Refund — ${cn.number}`, reference: refund.reference || cn.number, createdById: by, sourceType: 'credit_note_refund', sourceId: cn._id, sourceRef: cn.number, sourceKey: `creditnote:${cn._id}:refund:${refund._id}`,
    lines: [{ accountId: await systemAccount(orgId, 'ar'), debit: amt, description: `Refund ${cn.number}`, partyType: 'client', partyId: cn.clientId }, { accountId: bank, credit: amt, description: `Refund to client ${cn.number}` }] });
}

/** Settled expense claim: each approved line to its category account, input VAT recovered, WHT held, the rest paid from bank or cash. */
export async function postExpenseClaim(claim: any, by?: string) {
  const orgId = String(claim.organizationId); const rate = rateOf(claim);
  const lines: LineIn[] = []; let wht = 0;
  const vatAcc = await systemAccount(orgId, 'vat_input');
  for (const it of claim.items as any[]) {
    if (it.decision && it.decision !== 'approved') continue;
    const amt = ngn(it.amount, rate); if (amt <= 0) continue;
    lines.push({ accountId: await accountByCode(orgId, CATEGORY_ACCOUNT[it.category] || '6200'), debit: amt, description: `${it.category}: ${it.description}`.slice(0, 280), partyType: 'employee', partyId: claim.submittedById });
    const vat = ngn(it.tax?.vatAmount, rate); if (vat > 0) lines.push({ accountId: vatAcc, debit: vat, description: `Input VAT — ${it.description}`.slice(0, 280) });
    wht += ngn(it.tax?.whtAmount, rate);
  }
  const debits = round2(lines.reduce((s, l) => s + (l.debit || 0), 0)); if (debits <= 0) return null;
  const method = claim.settlement?.method;
  const cashOut = round2(debits - wht);
  const payAcc = method === 'cash' ? await systemAccount(orgId, 'cash') : await bankLedgerAccount(orgId, undefined);
  if (cashOut > 0) lines.push({ accountId: payAcc, credit: cashOut, description: `${claim.claimNo} paid${claim.settlement?.reference ? ` (${claim.settlement.reference})` : ''}` });
  if (wht > 0) lines.push({ accountId: await systemAccount(orgId, 'wht_payable'), credit: wht, description: `WHT withheld — ${claim.claimNo}` });
  return postJournal({ organizationId: orgId, date: claim.settlement?.paidAt || new Date(), memo: `Expense claim ${claim.claimNo}`, reference: claim.claimNo, lines, createdById: by, sourceType: 'expense', sourceId: claim._id, sourceRef: claim.claimNo, sourceKey: `expense:${claim._id}` });
}

/** Lines for the cost side of a bill or vendor credit: each line to its category account, plus input VAT. Returns the lines and the total. */
async function costLines(orgId: string, doc: any, rate: number, side: 'debit' | 'credit', prefix: string) {
  const lines: LineIn[] = []; let net = 0;
  for (const it of doc.items as any[]) {
    const amt = ngn(it.amount, rate); if (amt <= 0) continue; net += amt;
    lines.push({ accountId: await accountByCode(orgId, CATEGORY_ACCOUNT[it.category] || '6200'), [side]: amt, description: `${it.category || 'Other'}: ${it.description}`.slice(0, 280), partyType: 'vendor', partyId: doc.vendorId } as LineIn);
  }
  const vat = ngn(doc.vatAmount, rate);
  if (vat > 0) lines.push({ accountId: await systemAccount(orgId, 'vat_input'), [side]: vat, description: `Input VAT — ${prefix}` } as LineIn);
  return { lines, total: round2(net + vat) };
}

/** Bill approved: costs and input VAT are recognised and the supplier is owed the total. */
export async function postBill(bill: any, by?: string) {
  const orgId = String(bill.organizationId); const rate = rateOf(bill);
  const { lines, total } = await costLines(orgId, bill, rate, 'debit', bill.billNo); if (total <= 0) return null;
  lines.push({ accountId: await systemAccount(orgId, 'ap'), credit: total, description: `${bill.billNo}${bill.vendorBillNo ? ` (${bill.vendorBillNo})` : ''}`, partyType: 'vendor', partyId: bill.vendorId });
  return postJournal({ organizationId: orgId, date: bill.issueDate || new Date(), memo: `Bill ${bill.billNo}${bill.currency !== BASE_CURRENCY ? ` (${bill.currency} @ ${rate})` : ''}`, reference: bill.vendorBillNo || bill.billNo, lines, createdById: by, sourceType: 'bill', sourceId: bill._id, sourceRef: bill.billNo, sourceKey: `bill:${bill._id}` });
}

/** Payment to a supplier: accounts payable cleared; cash goes out net of any WHT we withheld, which we owe to the tax authority. */
export async function postBillPayment(bill: any, pay: any, by?: string) {
  const orgId = String(bill.organizationId); const rate = rateOf(bill);
  const settled = ngn(pay.amount, rate); const wht = Math.min(ngn(pay.whtDeducted, rate), settled); const cash = round2(settled - wht);
  if (settled <= 0) return null;
  const bank = pay.method === 'cash' ? await systemAccount(orgId, 'cash') : await bankLedgerAccount(orgId, pay.bankAccountId);
  const lines: LineIn[] = [{ accountId: await systemAccount(orgId, 'ap'), debit: settled, description: bill.billNo, partyType: 'vendor', partyId: bill.vendorId }];
  if (cash > 0) lines.push({ accountId: bank, credit: cash, description: `${bill.billNo} paid${pay.reference ? ` ${pay.reference}` : ''}` });
  if (wht > 0) lines.push({ accountId: await systemAccount(orgId, 'wht_payable'), credit: wht, description: `WHT withheld on ${bill.billNo}` });
  return postJournal({ organizationId: orgId, date: new Date(pay.paidOn), memo: `Payment made — ${bill.billNo}`, reference: pay.reference || bill.billNo, lines, createdById: by, sourceType: 'bill_payment', sourceId: bill._id, sourceRef: bill.billNo, sourceKey: `bill:${bill._id}:payment:${pay._id}` });
}

/** Vendor credit opened: the cost and input VAT are reduced and the supplier owes us (payable debit). */
export async function postVendorCredit(vc: any, by?: string) {
  const orgId = String(vc.organizationId); const rate = rateOf(vc);
  const { lines, total } = await costLines(orgId, vc, rate, 'credit', vc.number); if (total <= 0) return null;
  lines.push({ accountId: await systemAccount(orgId, 'ap'), debit: total, description: vc.number, partyType: 'vendor', partyId: vc.vendorId });
  return postJournal({ organizationId: orgId, date: vc.issueDate || new Date(), memo: `Vendor credit ${vc.number}`, reference: vc.number, lines, createdById: by, sourceType: 'vendor_credit', sourceId: vc._id, sourceRef: vc.number, sourceKey: `vendorcredit:${vc._id}` });
}

/** Cash received back from a supplier against a vendor credit. */
export async function postVendorCreditRefund(vc: any, refund: any, by?: string) {
  const orgId = String(vc.organizationId); const rate = rateOf(vc); const amt = ngn(refund.amount, rate); if (amt <= 0) return null;
  const bank = refund.method === 'cash' ? await systemAccount(orgId, 'cash') : await bankLedgerAccount(orgId, refund.bankAccountId);
  return postJournal({ organizationId: orgId, date: new Date(refund.date), memo: `Supplier refund — ${vc.number}`, reference: refund.reference || vc.number, createdById: by, sourceType: 'vendor_credit_refund', sourceId: vc._id, sourceRef: vc.number, sourceKey: `vendorcredit:${vc._id}:refund:${refund._id}`,
    lines: [{ accountId: bank, debit: amt, description: `Refund from supplier ${vc.number}` }, { accountId: await systemAccount(orgId, 'ap'), credit: amt, description: `Refund ${vc.number}`, partyType: 'vendor', partyId: vc.vendorId }] });
}

/** Never lets a ledger problem break the business action that triggered it; the failure is logged and backfill can retry. */
export async function safely<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
  try { return await fn(); } catch (e: any) { (await import('../utils/logger')).logger.error({ err: e?.message, label }, 'ledger posting failed'); return null; }
}

/* ------------------------------------------------------- reporting ---- */
export interface Balance { debit: number; credit: number }

/** Sums posted journal lines per account between two dates (either may be omitted). Done in memory because FerretDB has no aggregation. */
export async function balances(orgId: string, opts: { from?: Date; to?: Date; accountId?: string } = {}) {
  const q: any = { organizationId: orgId, status: 'posted' };
  if (opts.from || opts.to) q.date = { ...(opts.from ? { $gte: opts.from } : {}), ...(opts.to ? { $lte: opts.to } : {}) };
  const js = await Journal.find(q).select('lines date').lean();
  const m = new Map<string, Balance>();
  for (const j of js as any[]) for (const l of j.lines) {
    if (opts.accountId && String(l.accountId) !== opts.accountId) continue;
    const k = String(l.accountId); const b = m.get(k) || { debit: 0, credit: 0 };
    b.debit = round2(b.debit + (l.debit || 0)); b.credit = round2(b.credit + (l.credit || 0)); m.set(k, b);
  }
  return m;
}


/** Natural balance: debit-normal accounts (assets, expenses) positive when debits exceed credits, the others the reverse. */
export const natural = (type: string, b: Balance) => round2(type === 'asset' || type === 'expense' ? b.debit - b.credit : b.credit - b.debit);

export async function trialBalance(orgId: string, asOf: Date) {
  await ensureChart(orgId);
  const [accounts, bal] = await Promise.all([Account.find({ organizationId: orgId }).sort('code').lean(), balances(orgId, { to: endOfDay(asOf) })]);
  let totalDr = 0, totalCr = 0;
  const rows = (accounts as any[]).map((a) => {
    const b = bal.get(String(a._id)) || { debit: 0, credit: 0 }; const net = round2(b.debit - b.credit);
    const debit = net > 0 ? net : 0; const credit = net < 0 ? -net : 0; totalDr += debit; totalCr += credit;
    return { accountId: String(a._id), code: a.code, name: a.name, type: a.type, subtype: a.subtype, isActive: a.isActive, debit, credit };
  }).filter((r) => r.debit || r.credit || r.isActive);
  return { asOf, rows, totalDebit: round2(totalDr), totalCredit: round2(totalCr), balanced: Math.abs(totalDr - totalCr) < 0.01 };
}

export async function profitAndLoss(orgId: string, from: Date, to: Date) {
  await ensureChart(orgId);
  const [accounts, bal] = await Promise.all([Account.find({ organizationId: orgId, type: { $in: ['income', 'expense'] } }).sort('code').lean(), balances(orgId, { from: startOfDay(from), to: endOfDay(to) })]);
  const mk = (type: string, subtypes?: string[]) => (accounts as any[]).filter((a) => a.type === type && (!subtypes || subtypes.includes(a.subtype))).map((a) => ({ accountId: String(a._id), code: a.code, name: a.name, subtype: a.subtype, amount: natural(a.type, bal.get(String(a._id)) || { debit: 0, credit: 0 }) })).filter((r) => r.amount !== 0);
  const sum = (rs: any[]) => round2(rs.reduce((s, r) => s + r.amount, 0));
  const revenue = mk('income', ['revenue']); const otherIncome = mk('income', ['other_income']); const cogs = mk('expense', ['cost_of_sales']); const opex = mk('expense', ['operating_expense']); const otherExp = mk('expense', ['other_expense']);
  const grossProfit = round2(sum(revenue) - sum(cogs)); const operatingProfit = round2(grossProfit - sum(opex));
  const netProfit = round2(operatingProfit + sum(otherIncome) - sum(otherExp));
  return { from, to, revenue, totalRevenue: sum(revenue), costOfSales: cogs, totalCostOfSales: sum(cogs), grossProfit, operatingExpenses: opex, totalOperatingExpenses: sum(opex), operatingProfit, otherIncome, totalOtherIncome: sum(otherIncome), otherExpenses: otherExp, totalOtherExpenses: sum(otherExp), netProfit };
}

export async function balanceSheet(orgId: string, asOf: Date) {
  await ensureChart(orgId);
  const [accounts, bal] = await Promise.all([Account.find({ organizationId: orgId }).sort('code').lean(), balances(orgId, { to: endOfDay(asOf) })]);
  const rows = (accounts as any[]).map((a) => ({ accountId: String(a._id), code: a.code, name: a.name, type: a.type, subtype: a.subtype, amount: natural(a.type, bal.get(String(a._id)) || { debit: 0, credit: 0 }) }));
  const pick = (t: string) => rows.filter((r) => r.type === t && r.amount !== 0);
  const sum = (rs: any[]) => round2(rs.reduce((s, r) => s + r.amount, 0));
  const assets = pick('asset'); const liabilities = pick('liability'); const equity = pick('equity');
  const netProfit = round2(sum(rows.filter((r) => r.type === 'income')) - sum(rows.filter((r) => r.type === 'expense')));
  const totalAssets = sum(assets); const totalLiabilities = sum(liabilities); const totalEquity = round2(sum(equity) + netProfit);
  return { asOf, assets, totalAssets, liabilities, totalLiabilities, equity, netProfitToDate: netProfit, totalEquity, totalLiabilitiesAndEquity: round2(totalLiabilities + totalEquity), balanced: Math.abs(totalAssets - totalLiabilities - totalEquity) < 0.01 };
}

/** Running-balance listing for one account (Zoho's "Account Transactions" / general ledger). */
export async function accountTransactions(orgId: string, accountId: string, from: Date, to: Date) {
  const acc: any = await Account.findOne({ _id: accountId, organizationId: orgId });
  if (!acc) throw ApiError.notFound('Account not found');
  const openB = (await balances(orgId, { to: new Date(startOfDay(from).getTime() - 1), accountId })).get(accountId) || { debit: 0, credit: 0 };
  const opening = natural(acc.type, openB);
  const js: any[] = await Journal.find({ organizationId: orgId, status: 'posted', date: { $gte: startOfDay(from), $lte: endOfDay(to) }, 'lines.accountId': accountId }).sort('date createdAt').lean();
  let running = opening; let totalDr = 0, totalCr = 0; const rows: any[] = [];
  for (const j of js) for (const l of j.lines) {
    if (String(l.accountId) !== accountId) continue;
    const dr = l.debit || 0, cr = l.credit || 0; totalDr += dr; totalCr += cr;
    running = round2(running + (acc.type === 'asset' || acc.type === 'expense' ? dr - cr : cr - dr));
    rows.push({ journalId: String(j._id), number: j.number, date: j.date, memo: j.memo, description: l.description, sourceType: j.sourceType, sourceRef: j.sourceRef, partyName: l.partyName, debit: dr, credit: cr, balance: running });
  }
  return { account: { _id: String(acc._id), code: acc.code, name: acc.name, type: acc.type }, from, to, opening, rows, totalDebit: round2(totalDr), totalCredit: round2(totalCr), closing: running };
}
