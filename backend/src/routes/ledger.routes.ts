import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { requireModule } from '../middleware/modules';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiError } from '../utils/ApiError';
import { audit } from '../services/audit.service';
import { excludeDeleted } from '../utils/softDeletePlugin';
import { toCsv } from '../utils/csv';
import { Account, Journal, LedgerSetting, ACCOUNT_TYPES, ACCOUNT_SUBTYPES } from '../models/Ledger';
import { Invoice, round2 } from '../models/Finance';
import { ExpenseClaim } from '../models/Expense';
import { ensureChart, postJournal, reverseJournal, validateLines, assertNotLocked, balances, natural, trialBalance, profitAndLoss, balanceSheet, accountTransactions, postInvoice, postInvoicePayment, postExpenseClaim, systemAccount } from '../services/ledger.service';

const router = Router();
router.use(requireAuth);
const ledger = requireModule('ledger');
const reports = requireModule('financial_reports');

const oidStr = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');
const day = (s: any, fallback: Date) => { const d = s ? new Date(String(s)) : fallback; if (isNaN(d.getTime())) throw ApiError.badRequest('Invalid date'); return d; };
const yearStart = () => new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1));

/* ------------------------------------------------ chart of accounts ---- */
const accountBody = z.object({
  code: z.string().trim().min(1).max(20), name: z.string().trim().min(2).max(120),
  type: z.enum(ACCOUNT_TYPES), subtype: z.enum(ACCOUNT_SUBTYPES), parentId: oidStr.optional().nullable(), description: z.string().max(400).optional(),
});
const TYPE_OF_SUBTYPE: Record<string, string> = { cash: 'asset', bank: 'asset', receivable: 'asset', other_current_asset: 'asset', fixed_asset: 'asset', accumulated_depreciation: 'asset', other_asset: 'asset', payable: 'liability', tax_payable: 'liability', other_current_liability: 'liability', long_term_liability: 'liability', equity: 'equity', retained_earnings: 'equity', revenue: 'income', other_income: 'income', cost_of_sales: 'expense', operating_expense: 'expense', other_expense: 'expense' };

router.get('/meta', ledger, asyncHandler(async (_req, res) => {
  res.json({ success: true, data: { types: ACCOUNT_TYPES, subtypes: ACCOUNT_SUBTYPES.map((s) => ({ key: s, type: TYPE_OF_SUBTYPE[s] })) } });
}));

router.get('/accounts', requireModule('ledger', 'financial_reports'), asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; await ensureChart(orgId);
  const q: any = { organizationId: orgId };
  if (req.query.type) q.type = String(req.query.type);
  if (req.query.active === '1') q.isActive = true;
  const accounts: any[] = await Account.find(q).sort('code').lean();
  let bal: Map<string, any> | null = null;
  if (req.query.balances === '1') bal = await balances(orgId, {});
  const s = String(req.query.q || '').toLowerCase();
  const data = accounts.filter((a) => !s || `${a.code} ${a.name}`.toLowerCase().includes(s)).map((a) => ({ ...a, ...(bal ? { balance: natural(a.type, bal.get(String(a._id)) || { debit: 0, credit: 0 }) } : {}) }));
  res.json({ success: true, data });
}));

router.post('/accounts', ledger, asyncHandler(async (req, res) => {
  const d = accountBody.parse(req.body); const orgId = req.user!.organizationId;
  if (TYPE_OF_SUBTYPE[d.subtype] !== d.type) throw ApiError.badRequest(`"${d.subtype}" is not a ${d.type} account type.`);
  if (await Account.exists({ organizationId: orgId, code: d.code })) throw ApiError.conflict(`Account code ${d.code} is already used.`);
  if (d.parentId && !(await Account.exists({ _id: d.parentId, organizationId: orgId }))) throw ApiError.badRequest('Parent account not found');
  const a = await Account.create({ ...d, parentId: d.parentId || undefined, organizationId: orgId, createdById: req.user!.id });
  await audit(req, 'ledger.account_created', 'Account', String(a._id), { module: 'ledger', summary: `${a.code} ${a.name}` });
  res.status(201).json({ success: true, data: a });
}));

router.patch('/accounts/:id', ledger, asyncHandler(async (req, res) => {
  const d = accountBody.partial().parse(req.body); const orgId = req.user!.organizationId;
  const a: any = await Account.findOne({ _id: req.params.id, organizationId: orgId }); if (!a) throw ApiError.notFound('Account not found');
  if (d.type || d.subtype) {
    const used = await Journal.exists({ organizationId: orgId, 'lines.accountId': a._id });
    if (used && ((d.type && d.type !== a.type) || (d.subtype && TYPE_OF_SUBTYPE[d.subtype] !== a.type))) throw ApiError.conflict('This account already has transactions, so its type cannot move to another category.');
    if (d.subtype && TYPE_OF_SUBTYPE[d.subtype] !== (d.type || a.type)) throw ApiError.badRequest('That account type does not belong to the chosen category.');
  }
  if (d.code && d.code !== a.code && (await Account.exists({ organizationId: orgId, code: d.code }))) throw ApiError.conflict(`Account code ${d.code} is already used.`);
  Object.assign(a, d, { parentId: d.parentId === null ? undefined : d.parentId ?? a.parentId }); await a.save();
  res.json({ success: true, data: a });
}));

for (const [path, val] of [['active', true], ['inactive', false]] as const) {
  router.post(`/accounts/:id/${path}`, ledger, asyncHandler(async (req, res) => {
    const a: any = await Account.findOne({ _id: req.params.id, organizationId: req.user!.organizationId }); if (!a) throw ApiError.notFound('Account not found');
    if (!val && a.isSystem) throw ApiError.conflict('System accounts are used by automatic posting and cannot be made inactive.');
    a.isActive = val; await a.save(); res.json({ success: true, data: a });
  }));
}

router.delete('/accounts/:id', ledger, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId;
  const a: any = await Account.findOne({ _id: req.params.id, organizationId: orgId }); if (!a) throw ApiError.notFound('Account not found');
  if (a.isSystem) throw ApiError.conflict('System accounts cannot be deleted.');
  if (await Journal.exists({ organizationId: orgId, 'lines.accountId': a._id })) throw ApiError.conflict('This account has transactions. Make it inactive instead.');
  if (await Account.exists({ organizationId: orgId, parentId: a._id })) throw ApiError.conflict('Move or delete its sub-accounts first.');
  await a.deleteOne(); await audit(req, 'ledger.account_deleted', 'Account', String(a._id), { module: 'ledger', severity: 'medium', summary: `${a.code} ${a.name}` });
  res.json({ success: true });
}));

/* ------------------------------------------------------- journals ---- */
const lineBody = z.object({ accountId: oidStr, debit: z.coerce.number().min(0).max(1e13).optional(), credit: z.coerce.number().min(0).max(1e13).optional(), description: z.string().max(300).optional(), partyType: z.enum(['client', 'vendor', 'employee']).optional(), partyId: oidStr.optional(), partyName: z.string().max(160).optional() });
const journalBody = z.object({ date: z.string().min(8), memo: z.string().max(500).optional(), reference: z.string().max(100).optional(), lines: z.array(lineBody).min(2).max(200), status: z.enum(['draft', 'posted']).default('posted') });

router.get('/journals', ledger, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const page = Math.max(1, Number(req.query.page) || 1); const limit = Math.min(100, Number(req.query.limit) || 30);
  const q: any = { organizationId: orgId };
  if (req.query.status) q.status = String(req.query.status);
  if (req.query.source) q.sourceType = String(req.query.source);
  if (req.query.accountId) q['lines.accountId'] = String(req.query.accountId);
  if (req.query.from || req.query.to) q.date = { ...(req.query.from ? { $gte: day(req.query.from, new Date()) } : {}), ...(req.query.to ? { $lte: day(req.query.to, new Date()) } : {}) };
  if (req.query.q) { const re = new RegExp(String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); q.$or = [{ number: re }, { memo: re }, { reference: re }, { sourceRef: re }]; }
  const [rows, total] = await Promise.all([Journal.find(q).sort('-date -createdAt').skip((page - 1) * limit).limit(limit).select('-lines').lean(), Journal.countDocuments(q)]);
  res.json({ success: true, data: rows, meta: { page, limit, total } });
}));

router.get('/journals/:id', ledger, asyncHandler(async (req, res) => {
  const j: any = await Journal.findOne({ _id: req.params.id, organizationId: req.user!.organizationId }).populate('lines.accountId', 'code name type').lean();
  if (!j) throw ApiError.notFound('Journal not found'); res.json({ success: true, data: j });
}));

router.post('/journals', ledger, asyncHandler(async (req, res) => {
  const d = journalBody.parse(req.body);
  const j = await postJournal({ organizationId: req.user!.organizationId, date: day(d.date, new Date()), memo: d.memo, reference: d.reference, lines: d.lines, status: d.status, createdById: req.user!.id, sourceType: 'manual' });
  await audit(req, 'ledger.journal_created', 'Journal', String(j._id), { module: 'ledger', severity: 'medium', summary: `${j.number} (${j.status}) ${j.total}` });
  res.status(201).json({ success: true, data: j });
}));

router.put('/journals/:id', ledger, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const d = journalBody.partial({ status: true }).parse(req.body);
  const j: any = await Journal.findOne({ _id: req.params.id, organizationId: orgId }); if (!j) throw ApiError.notFound('Journal not found');
  if (j.status !== 'draft') throw ApiError.conflict('Posted journals cannot be edited. Reverse it and post a corrected one.');
  const { lines, total } = await validateLines(orgId, d.lines); const date = day(d.date, j.date);
  if (d.status === 'posted') await assertNotLocked(orgId, date);
  Object.assign(j, { date, memo: d.memo, reference: d.reference, lines, total, status: d.status || 'draft', postedAt: d.status === 'posted' ? new Date() : undefined }); await j.save();
  res.json({ success: true, data: j });
}));

router.post('/journals/:id/publish', ledger, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const j: any = await Journal.findOne({ _id: req.params.id, organizationId: orgId }); if (!j) throw ApiError.notFound('Journal not found');
  if (j.status !== 'draft') throw ApiError.conflict('This journal is already posted.');
  await validateLines(orgId, j.lines.map((l: any) => ({ accountId: String(l.accountId), debit: l.debit, credit: l.credit }))); await assertNotLocked(orgId, j.date);
  j.status = 'posted'; j.postedAt = new Date(); await j.save();
  await audit(req, 'ledger.journal_posted', 'Journal', String(j._id), { module: 'ledger', severity: 'medium', summary: `${j.number} ${j.total}` });
  res.json({ success: true, data: j });
}));

router.post('/journals/:id/reverse', ledger, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const date = req.body?.date ? day(req.body.date, new Date()) : new Date();
  await assertNotLocked(orgId, date);
  const rev = await reverseJournal(orgId, req.params.id, { date, by: req.user!.id, memo: req.body?.reason ? `Reversal — ${String(req.body.reason).slice(0, 200)}` : undefined });
  await audit(req, 'ledger.journal_reversed', 'Journal', req.params.id, { module: 'ledger', severity: 'high', summary: `Reversed by ${rev.number}` });
  res.status(201).json({ success: true, data: rev });
}));

router.delete('/journals/:id', ledger, asyncHandler(async (req, res) => {
  const j: any = await Journal.findOne({ _id: req.params.id, organizationId: req.user!.organizationId }); if (!j) throw ApiError.notFound('Journal not found');
  if (j.status !== 'draft') throw ApiError.conflict('Only draft journals can be deleted. Reverse a posted journal instead.');
  await j.deleteOne(); res.json({ success: true });
}));

/* ----------------------------------------- opening balances, settings ---- */
router.post('/opening-balances', ledger, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; await ensureChart(orgId);
  const body = z.object({ date: z.string(), lines: z.array(z.object({ accountId: oidStr, debit: z.coerce.number().min(0).optional(), credit: z.coerce.number().min(0).optional() })).min(1).max(200) }).parse(req.body);
  if (await Journal.exists({ organizationId: orgId, sourceType: 'opening_balance', reversedById: { $exists: false }, reversalOfId: { $exists: false } })) throw ApiError.conflict('Opening balances were already entered. Reverse that journal first to enter them again.');
  const lines = body.lines.map((l) => ({ ...l })); const dr = round2(lines.reduce((s, l) => s + (l.debit || 0), 0)); const cr = round2(lines.reduce((s, l) => s + (l.credit || 0), 0));
  if (dr !== cr) lines.push({ accountId: await systemAccount(orgId, 'opening_equity'), debit: dr < cr ? round2(cr - dr) : 0, credit: dr > cr ? round2(dr - cr) : 0 });
  const j = await postJournal({ organizationId: orgId, date: day(body.date, new Date()), memo: 'Opening balances', lines, createdById: req.user!.id, sourceType: 'opening_balance', sourceKey: 'opening_balance' });
  await audit(req, 'ledger.opening_balances', 'Journal', String(j._id), { module: 'ledger', severity: 'high', summary: `${j.number} ${j.total}` });
  res.status(201).json({ success: true, data: j });
}));

router.get('/settings', requireModule('ledger', 'financial_reports'), asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; await ensureChart(orgId);
  res.json({ success: true, data: (await LedgerSetting.findOne({ organizationId: orgId }).lean()) || {} });
}));
router.put('/settings', ledger, asyncHandler(async (req, res) => {
  if (!['ceo', 'coo', 'super_admin', 'finance'].includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can lock the books.');
  const d = z.object({ lockDate: z.string().nullable().optional(), lockReason: z.string().max(200).optional(), fiscalYearStartMonth: z.coerce.number().int().min(1).max(12).optional() }).parse(req.body);
  const set: any = {}; const unset: any = {};
  if (d.lockDate === null || d.lockDate === '') { unset.lockDate = 1; unset.lockReason = 1; } else if (d.lockDate) { set.lockDate = day(d.lockDate, new Date()); set.lockReason = d.lockReason; }
  if (d.fiscalYearStartMonth) set.fiscalYearStartMonth = d.fiscalYearStartMonth;
  const s = await LedgerSetting.findOneAndUpdate({ organizationId: req.user!.organizationId }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true, upsert: true });
  await audit(req, 'ledger.settings_changed', 'LedgerSetting', String(s!._id), { module: 'ledger', severity: 'high', summary: d.lockDate ? `Books locked to ${d.lockDate}` : 'Ledger settings changed' });
  res.json({ success: true, data: s });
}));

/** Posts every existing invoice, payment and paid expense that has no journal yet. Safe to run repeatedly. */
router.post('/backfill', ledger, asyncHandler(async (req, res) => {
  if (!['ceo', 'coo', 'super_admin', 'finance'].includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can run this.');
  const orgId = req.user!.organizationId; await ensureChart(orgId);
  const out = { invoices: 0, payments: 0, expenses: 0, skipped: 0, errors: [] as string[] };
  const invs: any[] = await Invoice.find(excludeDeleted({ organizationId: orgId, status: { $in: ['approved', 'sent', 'partially_paid', 'paid'] } }));
  for (const inv of invs) {
    try {
      if (!(await Journal.exists({ organizationId: orgId, sourceKey: `invoice:${inv._id}` }))) { if (await postInvoice(inv, req.user!.id)) out.invoices++; else out.skipped++; }
      for (const p of inv.payments) if (!(await Journal.exists({ organizationId: orgId, sourceKey: `invoice:${inv._id}:payment:${p._id}` }))) { if (await postInvoicePayment(inv, p, req.user!.id)) out.payments++; }
    } catch (e: any) { out.errors.push(`${inv.invoiceNo}: ${e.message}`); }
  }
  const claims: any[] = await ExpenseClaim.find({ organizationId: orgId, status: 'paid' });
  for (const c of claims) {
    try { if (!(await Journal.exists({ organizationId: orgId, sourceKey: `expense:${c._id}` }))) { if (await postExpenseClaim(c, req.user!.id)) out.expenses++; else out.skipped++; } } catch (e: any) { out.errors.push(`${c.claimNo}: ${e.message}`); }
  }
  await audit(req, 'ledger.backfill', 'Journal', undefined, { module: 'ledger', severity: 'high', summary: `Posted ${out.invoices} invoices, ${out.payments} payments, ${out.expenses} expense claims` });
  res.json({ success: true, data: out });
}));

/* ------------------------------------------------------- reports ---- */
const send = (req: any, res: any, data: any, csv: () => { cols: Array<{ key: string; label: string }>; rows: any[]; name: string }) => {
  if (req.query.format === 'csv') { const c = csv(); res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="${c.name}.csv"`); return res.send(toCsv(c.cols, c.rows)); }
  return res.json({ success: true, data });
};

router.get('/reports/trial-balance', reports, asyncHandler(async (req, res) => {
  const asOf = day(req.query.asOf, new Date()); const data = await trialBalance(req.user!.organizationId, asOf);
  send(req, res, data, () => ({ name: `trial-balance-${asOf.toISOString().slice(0, 10)}`, cols: [{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'type', label: 'Type' }, { key: 'debit', label: 'Debit' }, { key: 'credit', label: 'Credit' }], rows: [...data.rows, { code: '', name: 'TOTAL', type: '', debit: data.totalDebit, credit: data.totalCredit }] }));
}));
router.get('/reports/profit-loss', reports, asyncHandler(async (req, res) => {
  const from = day(req.query.from, yearStart()); const to = day(req.query.to, new Date()); const d = await profitAndLoss(req.user!.organizationId, from, to);
  send(req, res, d, () => { const rows: any[] = []; const sec = (t: string, rs: any[], tot: number) => { rows.push({ section: t, name: '', amount: '' }); rs.forEach((r) => rows.push({ section: '', name: `${r.code} ${r.name}`, amount: r.amount })); rows.push({ section: `Total ${t}`, name: '', amount: tot }); };
    sec('Revenue', d.revenue, d.totalRevenue); sec('Cost of services', d.costOfSales, d.totalCostOfSales); rows.push({ section: 'GROSS PROFIT', name: '', amount: d.grossProfit }); sec('Operating expenses', d.operatingExpenses, d.totalOperatingExpenses); rows.push({ section: 'OPERATING PROFIT', name: '', amount: d.operatingProfit }); sec('Other income', d.otherIncome, d.totalOtherIncome); sec('Other expenses', d.otherExpenses, d.totalOtherExpenses); rows.push({ section: 'NET PROFIT', name: '', amount: d.netProfit });
    return { name: 'profit-and-loss', cols: [{ key: 'section', label: 'Section' }, { key: 'name', label: 'Account' }, { key: 'amount', label: 'Amount (NGN)' }], rows }; });
}));
router.get('/reports/balance-sheet', reports, asyncHandler(async (req, res) => {
  const asOf = day(req.query.asOf, new Date()); const d = await balanceSheet(req.user!.organizationId, asOf);
  send(req, res, d, () => { const rows: any[] = []; const sec = (t: string, rs: any[], tot: number) => { rows.push({ section: t, name: '', amount: '' }); rs.forEach((r) => rows.push({ section: '', name: `${r.code} ${r.name}`, amount: r.amount })); rows.push({ section: `Total ${t}`, name: '', amount: tot }); };
    sec('Assets', d.assets, d.totalAssets); sec('Liabilities', d.liabilities, d.totalLiabilities); sec('Equity', d.equity, round2(d.totalEquity - d.netProfitToDate)); rows.push({ section: 'Net profit to date', name: '', amount: d.netProfitToDate }); rows.push({ section: 'Total equity', name: '', amount: d.totalEquity });
    return { name: `balance-sheet-${asOf.toISOString().slice(0, 10)}`, cols: [{ key: 'section', label: 'Section' }, { key: 'name', label: 'Account' }, { key: 'amount', label: 'Amount (NGN)' }], rows }; });
}));
router.get('/reports/account-transactions', reports, asyncHandler(async (req, res) => {
  const accountId = oidStr.parse(req.query.accountId); const from = day(req.query.from, yearStart()); const to = day(req.query.to, new Date());
  const d = await accountTransactions(req.user!.organizationId, accountId, from, to);
  send(req, res, d, () => ({ name: `account-${d.account.code}`, cols: [{ key: 'date', label: 'Date' }, { key: 'number', label: 'Journal' }, { key: 'memo', label: 'Memo' }, { key: 'debit', label: 'Debit' }, { key: 'credit', label: 'Credit' }, { key: 'balance', label: 'Balance' }], rows: d.rows.map((r) => ({ ...r, date: new Date(r.date).toISOString().slice(0, 10) })) }));
}));

export default router;
