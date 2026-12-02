import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { requireModule } from '../middleware/modules';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiError } from '../utils/ApiError';
import { audit } from '../services/audit.service';
import { excludeDeleted } from '../utils/softDeletePlugin';
import { BankAccount } from '../models/Finance';
import { Account } from '../models/Ledger';
import { BankTransaction, BankRule, BankReconciliation } from '../models/Banking';
import { parseStatement, fingerprints } from '../services/bankStatement.service';
import { bankLedgerIds, candidatesFor, matchTxn, categorizeTxn, unmatchTxn, processTransactions } from '../services/banking.service';
import { balances } from '../services/ledger.service';

const router = Router();
router.use(requireAuth, requireModule('banking'));
const LEADERS = ['finance', 'coo', 'ceo', 'super_admin'];
const leaders = (req: any) => { if (!LEADERS.includes(req.user.role)) throw ApiError.forbidden('Only finance leadership can do this.'); };
const oidStr = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');
const r2 = (n: number) => Math.round(n * 100) / 100;
const endOfDay = (d: Date) => new Date(new Date(d).setUTCHours(23, 59, 59, 999));
const day = (s: any, what = 'date') => { const d = new Date(String(s)); if (isNaN(+d)) throw ApiError.badRequest(`Enter a valid ${what}.`); return d; };

async function bankOf(orgId: string, id: string) {
  const b: any = await BankAccount.findOne(excludeDeleted({ _id: id, organizationId: orgId })); if (!b) throw ApiError.badRequest('Bank account not found.');
  if (b.currency !== 'NGN') throw ApiError.badRequest(`${b.currency} accounts are not supported in Banking yet. The ledger is kept in naira.`);
  return b;
}
async function txnOf(req: any): Promise<any> { const t: any = await BankTransaction.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user.organizationId })); if (!t) throw ApiError.notFound('Transaction not found'); return t; }

/* ------------------------------------------------------------ transactions */
router.get('/transactions', asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const { bankAccountId, status, from, to, q } = req.query as Record<string, string>;
  const page = Math.max(1, Number(req.query.page) || 1); const limit = Math.min(200, Number(req.query.limit) || 50);
  const f: any = { organizationId: orgId }; if (bankAccountId) f.bankAccountId = bankAccountId; if (status) f.status = status;
  if (from || to) f.date = { ...(from ? { $gte: day(from) } : {}), ...(to ? { $lte: endOfDay(day(to)) } : {}) };
  if (q) { const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); f.$or = [{ description: rx }, { reference: rx }]; }
  const [rows, total] = await Promise.all([BankTransaction.find(excludeDeleted(f)).sort('-date -createdAt').skip((page - 1) * limit).limit(limit).lean(), BankTransaction.countDocuments(excludeDeleted(f))]);
  const ids = Array.from(new Set(rows.map((r: any) => r.suggestedAccountId).filter(Boolean).map(String))); const accs: any[] = ids.length ? await Account.find({ _id: { $in: ids } }).select('code name').lean() : [];
  const nm = new Map(accs.map((a) => [String(a._id), `${a.code} ${a.name}`]));
  res.json({ success: true, data: rows.map((r: any) => ({ ...r, suggestedAccountName: r.suggestedAccountId ? nm.get(String(r.suggestedAccountId)) : undefined })), pagination: { page, pages: Math.ceil(total / limit), total } });
}));

router.post('/transactions', asyncHandler(async (req, res) => {
  const b = z.object({ bankAccountId: oidStr, date: z.string(), description: z.string().trim().min(1).max(500), reference: z.string().max(120).optional(), amount: z.coerce.number().refine((n) => n !== 0, 'Amount cannot be zero') }).parse(req.body);
  await bankOf(req.user!.organizationId, b.bankAccountId);
  const t: any = await BankTransaction.create({ ...b, amount: r2(b.amount), date: day(b.date), organizationId: req.user!.organizationId, source: 'manual', createdById: req.user!.id });
  await processTransactions(req.user!.organizationId, [t], req.user!.id);
  res.status(201).json({ success: true, data: await BankTransaction.findById(t._id).lean() });
}));

/** Statement import. With preview=true nothing is saved: you see how the file was read and fix the column choices. */
router.post('/import', asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId;
  const b = z.object({
    bankAccountId: oidStr, csv: z.string().min(1, 'The file is empty').max(1_800_000), preview: z.boolean().optional(), dateOrder: z.enum(['dmy', 'mdy']).optional(), hasHeader: z.boolean().optional(),
    mapping: z.object({ date: z.number().int().min(0).optional(), description: z.number().int().min(0).optional(), reference: z.number().int().min(0).optional(), debit: z.number().int().min(0).optional(), credit: z.number().int().min(0).optional(), amount: z.number().int().min(0).optional(), balance: z.number().int().min(0).optional() }).optional(),
  }).parse(req.body);
  await bankOf(orgId, b.bankAccountId);
  const parsed = parseStatement(b.csv, { mapping: b.mapping, dateOrder: b.dateOrder, hasHeader: b.hasHeader });
  const fps = fingerprints(b.bankAccountId, parsed.rows);
  const existing = new Set((await BankTransaction.find({ organizationId: orgId, bankAccountId: b.bankAccountId, fingerprint: { $in: fps } }).select('fingerprint').lean()).map((x: any) => x.fingerprint));
  const fresh = parsed.rows.map((row, i) => ({ row, fp: fps[i], duplicate: existing.has(fps[i]) }));
  const summary = { header: parsed.header, mapping: parsed.mapping, errors: parsed.errors, total: parsed.rows.length, duplicates: fresh.filter((x) => x.duplicate).length, toImport: fresh.filter((x) => !x.duplicate).length, sample: parsed.rows.slice(0, 8) };
  if (b.preview || !summary.toImport) return res.json({ success: true, data: { ...summary, imported: 0, preview: !!b.preview } });
  if (parsed.errors.some((e) => e.line === 0)) throw ApiError.badRequest(parsed.errors[0].error);
  const batchId = crypto.randomBytes(6).toString('hex');
  const docs = await BankTransaction.insertMany(fresh.filter((x) => !x.duplicate).map((x) => ({ organizationId: orgId, bankAccountId: b.bankAccountId, date: x.row.date, description: x.row.description, reference: x.row.reference, amount: x.row.amount, balance: x.row.balance, source: 'import', batchId, fingerprint: x.fp, createdById: req.user!.id })));
  const proc = await processTransactions(orgId, docs as any[], req.user!.id);
  await audit(req, 'bank.import', 'BankTransaction', batchId, { module: 'banking', summary: `${docs.length} lines imported` });
  res.status(201).json({ success: true, data: { ...summary, imported: docs.length, batchId, ...proc } });
}));

router.post('/auto-match', asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const f: any = { organizationId: orgId, status: 'unmatched' }; if (req.body?.bankAccountId) f.bankAccountId = req.body.bankAccountId;
  const rows = await BankTransaction.find(excludeDeleted(f)).limit(2000); const out = await processTransactions(orgId, rows as any[], req.user!.id);
  res.json({ success: true, data: { checked: rows.length, ...out } });
}));

router.get('/transactions/:id/suggestions', asyncHandler(async (req, res) => {
  const t = await txnOf(req); res.json({ success: true, data: await candidatesFor(req.user!.organizationId, t, undefined, 10) });
}));

router.post('/transactions/:id/match', asyncHandler(async (req, res) => {
  const { journalId } = z.object({ journalId: oidStr }).parse(req.body); const t = await txnOf(req);
  if (t.status !== 'unmatched') throw ApiError.conflict('This line is already dealt with.');
  const cands = await candidatesFor(req.user!.organizationId, t, undefined, 60); if (!cands.some((c) => c.journalId === journalId)) throw ApiError.badRequest('That ledger entry does not fit this line: the amount must be the same and it must not already be matched.');
  res.json({ success: true, data: await matchTxn(t, journalId, 'manual') });
}));

router.post('/transactions/:id/categorize', asyncHandler(async (req, res) => {
  leaders(req); const b = z.object({ accountId: oidStr, memo: z.string().max(280).optional() }).parse(req.body); const t = await txnOf(req);
  if (t.status !== 'unmatched') throw ApiError.conflict('This line is already dealt with.');
  const out = await categorizeTxn(t, b.accountId, b.memo, req.user!.id, 'manual');
  await audit(req, 'bank.categorize', 'BankTransaction', String(t._id), { module: 'banking', severity: 'high', summary: `${t.amount} → ${out.categoryName}` });
  res.json({ success: true, data: out });
}));

router.post('/transactions/:id/unmatch', asyncHandler(async (req, res) => {
  leaders(req); const t = await txnOf(req); if (!['matched', 'categorized'].includes(t.status)) throw ApiError.conflict('Nothing to undo on this line.');
  res.json({ success: true, data: await unmatchTxn(t, req.user!.id) });
}));

router.post('/transactions/:id/exclude', asyncHandler(async (req, res) => {
  const t = await txnOf(req); if (t.status !== 'unmatched') throw ApiError.conflict('Only an unmatched line can be excluded.');
  if (!req.body?.reason) throw ApiError.badRequest('Say why it is excluded (for example, a duplicate).');
  t.status = 'excluded'; t.excludeReason = String(req.body.reason).slice(0, 200); await t.save(); res.json({ success: true, data: t });
}));
router.post('/transactions/:id/restore', asyncHandler(async (req, res) => {
  const t = await txnOf(req); if (t.status !== 'excluded') throw ApiError.conflict('This line is not excluded.'); t.status = 'unmatched'; t.excludeReason = undefined; await t.save(); res.json({ success: true, data: t });
}));
router.delete('/transactions/:id', asyncHandler(async (req, res) => {
  const t = await txnOf(req); if (!['unmatched', 'excluded'].includes(t.status)) throw ApiError.conflict('Undo the match first, then delete.');
  t.isDeleted = true; t.deletedAt = new Date(); t.deletedById = req.user!.id; await t.save(); res.json({ success: true });
}));

/* ------------------------------------------------------------------- rules */
const ruleBody = z.object({
  name: z.string().trim().min(1).max(120), bankAccountId: oidStr.nullable().optional(), direction: z.enum(['in', 'out', 'any']).default('any'), contains: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  amountMin: z.coerce.number().min(0).nullable().optional(), amountMax: z.coerce.number().min(0).nullable().optional(), accountId: oidStr, memo: z.string().max(200).optional(),
  autoPost: z.boolean().default(false), priority: z.coerce.number().int().min(1).max(1000).default(100), active: z.boolean().default(true),
});
async function checkRule(orgId: string, b: z.infer<typeof ruleBody>) {
  if (!b.contains.length && b.amountMin == null && b.amountMax == null) throw ApiError.badRequest('A rule needs at least some words to look for, or an amount range. Otherwise it would match everything.');
  if (b.amountMin != null && b.amountMax != null && b.amountMin > b.amountMax) throw ApiError.badRequest('The minimum amount is above the maximum.');
  const acc: any = await Account.findOne({ _id: b.accountId, organizationId: orgId }); if (!acc || !acc.isActive) throw ApiError.badRequest('Choose an active ledger account.'); if (acc.subtype === 'bank') throw ApiError.badRequest('A rule cannot post to a bank account. Choose the income or expense side.');
  if (b.bankAccountId) await bankOf(orgId, b.bankAccountId);
}
router.get('/rules', asyncHandler(async (req, res) => {
  const rows: any[] = await BankRule.find(excludeDeleted({ organizationId: req.user!.organizationId })).sort('priority name').lean(); const accs: any[] = await Account.find({ _id: { $in: rows.map((r) => r.accountId) } }).select('code name').lean(); const nm = new Map(accs.map((a) => [String(a._id), `${a.code} ${a.name}`]));
  res.json({ success: true, data: rows.map((r) => ({ ...r, accountName: nm.get(String(r.accountId)) })) });
}));
router.post('/rules', asyncHandler(async (req, res) => {
  const b = ruleBody.parse(req.body); if (b.autoPost) leaders(req); await checkRule(req.user!.organizationId, b);
  const r = await BankRule.create({ ...b, bankAccountId: b.bankAccountId || undefined, organizationId: req.user!.organizationId, createdById: req.user!.id }); res.status(201).json({ success: true, data: r });
}));
router.put('/rules/:id', asyncHandler(async (req, res) => {
  const b = ruleBody.parse(req.body); if (b.autoPost) leaders(req); await checkRule(req.user!.organizationId, b);
  const r: any = await BankRule.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })); if (!r) throw ApiError.notFound('Rule not found');
  Object.assign(r, { ...b, bankAccountId: b.bankAccountId || undefined, amountMin: b.amountMin ?? undefined, amountMax: b.amountMax ?? undefined }); await r.save(); res.json({ success: true, data: r });
}));
router.delete('/rules/:id', asyncHandler(async (req, res) => {
  const r: any = await BankRule.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })); if (!r) throw ApiError.notFound('Rule not found'); r.isDeleted = true; r.deletedAt = new Date(); r.deletedById = req.user!.id; await r.save(); res.json({ success: true });
}));

/* -------------------------------------------------------- summary & recon */
async function lastRecon(orgId: string, bankAccountId: string) { return BankReconciliation.findOne({ organizationId: orgId, bankAccountId, status: 'completed' }).sort('-statementDate -createdAt'); }

router.get('/summary', asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const bankAccountId = String(req.query.bankAccountId || ''); await bankOf(orgId, bankAccountId);
  const { own } = await bankLedgerIds(orgId, bankAccountId); const bal = (await balances(orgId, { accountId: own })).get(own) || { debit: 0, credit: 0 };
  const rows: any[] = await BankTransaction.find(excludeDeleted({ organizationId: orgId, bankAccountId })).select('status amount reconciliationId').lean();
  const count = (st: string) => rows.filter((r) => r.status === st).length; const lr: any = await lastRecon(orgId, bankAccountId);
  const outstanding = rows.filter((r) => ['matched', 'categorized'].includes(r.status) && !r.reconciliationId);
  res.json({ success: true, data: { ledgerBalance: r2(bal.debit - bal.credit), counts: { unmatched: count('unmatched'), matched: count('matched'), categorized: count('categorized'), excluded: count('excluded') }, readyToReconcile: outstanding.length, readyNet: r2(outstanding.reduce((s, r) => s + r.amount, 0)), lastReconciled: lr ? { _id: lr._id, statementDate: lr.statementDate, endingBalance: lr.statementEndingBalance } : null } });
}));

async function reconPlan(orgId: string, q: { bankAccountId: string; statementDate: string; statementEndingBalance: any; openingBalance?: any; transactionIds?: string[] }) {
  await bankOf(orgId, q.bankAccountId); const sd = day(q.statementDate, 'statement date'); const last: any = await lastRecon(orgId, q.bankAccountId);
  if (last && sd < new Date(last.statementDate)) throw ApiError.badRequest(`The statement date is before your last reconciliation (${new Date(last.statementDate).toISOString().slice(0, 10)}).`);
  const opening = last ? last.statementEndingBalance : r2(Number(q.openingBalance) || 0); const ending = r2(Number(q.statementEndingBalance)); if (!isFinite(ending)) throw ApiError.badRequest('Enter the closing balance shown on the statement.');
  const f: any = { organizationId: orgId, bankAccountId: q.bankAccountId, status: { $in: ['matched', 'categorized'] }, reconciliationId: { $exists: false }, date: { $lte: endOfDay(sd) } }; if (q.transactionIds?.length) f._id = { $in: q.transactionIds };
  const txns: any[] = await BankTransaction.find(excludeDeleted(f)).sort('date createdAt');
  const net = r2(txns.reduce((s, t) => s + t.amount, 0)); const computed = r2(opening + net); const difference = r2(ending - computed);
  const unmatchedBefore = await BankTransaction.countDocuments(excludeDeleted({ organizationId: orgId, bankAccountId: q.bankAccountId, status: 'unmatched', date: { $lte: endOfDay(sd) } }));
  return { txns, sd, opening, ending, net, computed, difference, unmatchedBefore, firstTime: !last };
}

router.get('/reconcile/preview', asyncHandler(async (req, res) => {
  const p = await reconPlan(req.user!.organizationId, req.query as any);
  res.json({ success: true, data: { openingBalance: p.opening, firstTime: p.firstTime, statementEndingBalance: p.ending, clearedNet: p.net, computedEnding: p.computed, difference: p.difference, balanced: Math.abs(p.difference) < 0.005, count: p.txns.length, unmatchedBefore: p.unmatchedBefore, transactions: p.txns.map((t) => ({ _id: t._id, date: t.date, description: t.description, amount: t.amount, status: t.status })) } });
}));

router.post('/reconcile', asyncHandler(async (req, res) => {
  leaders(req); const b = z.object({ bankAccountId: oidStr, statementDate: z.string(), statementEndingBalance: z.coerce.number(), openingBalance: z.coerce.number().optional(), transactionIds: z.array(oidStr).optional() }).parse(req.body);
  const p = await reconPlan(req.user!.organizationId, b);
  if (!p.txns.length) throw ApiError.badRequest('There is nothing matched and unreconciled up to that date.');
  if (Math.abs(p.difference) >= 0.005) throw ApiError.conflict(`The statement does not agree yet: it is ${p.difference > 0 ? 'above' : 'below'} the cleared transactions by ${Math.abs(p.difference).toFixed(2)}. Match or add the missing lines, or check the closing balance.`);
  const rec: any = await BankReconciliation.create({ organizationId: req.user!.organizationId, bankAccountId: b.bankAccountId, statementDate: p.sd, openingBalance: p.opening, statementEndingBalance: p.ending, clearedNet: p.net, count: p.txns.length, completedById: req.user!.id, completedByName: req.user!.name });
  await BankTransaction.updateMany({ _id: { $in: p.txns.map((t) => t._id) } }, { $set: { reconciliationId: rec._id, reconciledAt: new Date() } });
  await audit(req, 'bank.reconciled', 'BankReconciliation', String(rec._id), { module: 'banking', severity: 'high', summary: `${p.txns.length} lines to ${p.sd.toISOString().slice(0, 10)}, closing ${p.ending}` });
  res.status(201).json({ success: true, data: rec });
}));

router.get('/reconciliations', asyncHandler(async (req, res) => {
  const f: any = { organizationId: req.user!.organizationId }; if (req.query.bankAccountId) f.bankAccountId = req.query.bankAccountId;
  res.json({ success: true, data: await BankReconciliation.find(f).sort('-statementDate -createdAt').limit(100).lean() });
}));

/** Only the most recent reconciliation can be undone, so the opening balance chain never breaks. */
router.post('/reconciliations/:id/undo', asyncHandler(async (req, res) => {
  leaders(req); const orgId = req.user!.organizationId; const rec: any = await BankReconciliation.findOne({ _id: req.params.id, organizationId: orgId }); if (!rec) throw ApiError.notFound('Reconciliation not found');
  if (rec.status !== 'completed') throw ApiError.conflict('Already undone.'); const last: any = await lastRecon(orgId, String(rec.bankAccountId)); if (!last || String(last._id) !== String(rec._id)) throw ApiError.conflict('Only the most recent reconciliation can be undone.');
  await BankTransaction.updateMany({ reconciliationId: rec._id }, { $unset: { reconciliationId: '', reconciledAt: '' } });
  rec.status = 'undone'; rec.undoneAt = new Date(); rec.undoneById = req.user!.id; await rec.save();
  await audit(req, 'bank.reconciliation_undone', 'BankReconciliation', String(rec._id), { module: 'banking', severity: 'high', summary: `to ${rec.statementDate.toISOString().slice(0, 10)}` });
  res.json({ success: true, data: rec });
}));

export default router;
