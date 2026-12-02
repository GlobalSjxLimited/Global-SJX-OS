import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { requireModule } from '../middleware/modules';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiError } from '../utils/ApiError';
import { audit } from '../services/audit.service';
import { excludeDeleted } from '../utils/softDeletePlugin';
import { toCsv } from '../utils/csv';
import { env } from '../config/env';
import { nextNumber } from '../models/Access';
import { Client } from '../models/Client';
import { Invoice, BankAccount, CURRENCIES, computeInvoice, round2 } from '../models/Finance';
import { SalesDoc, RecurringInvoice, SALES_DOC_TYPES, computeSalesDoc } from '../models/SalesDoc';
import { createDraftInvoice, fxFor } from './finance.routes';
import { salesDocPdf } from '../services/pdf.service';
import { sendMail } from '../services/email.service';
import { renderEmail, kvTable, money, fmtDate } from '../services/mail.templates';
import { postCreditNote, postCreditNoteRefund, reverseBySource, safely } from '../services/ledger.service';
import { addInterval, runDueRecurring, runRecurringOnce, receivablesAging, defaultCollectionBank } from '../services/sales.service';

const sales = requireModule('sales_documents');
const LEADERS = ['finance', 'coo', 'ceo', 'super_admin'];
const oidStr = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');
const PREFIX: Record<string, string> = { estimate: 'EST', sales_order: 'SO', credit_note: 'CN' };
const LABEL: Record<string, string> = { estimate: 'Estimate', sales_order: 'Sales order', credit_note: 'Credit note' };
const TYPE_PATH: Record<string, (typeof SALES_DOC_TYPES)[number]> = { estimates: 'estimate', 'sales-orders': 'sales_order', 'credit-notes': 'credit_note' };

const itemIn = z.object({ description: z.string().trim().min(1, 'Every line needs a description').max(400), quantity: z.coerce.number().min(0).max(1e9).default(1), unitFee: z.coerce.number().min(0).max(1e13).default(0) });
const docBody = z.object({
  type: z.enum(SALES_DOC_TYPES), clientId: oidStr, referenceNo: z.string().max(100).optional(), subject: z.string().max(200).optional(),
  issueDate: z.string().optional(), expiryDate: z.string().nullable().optional(), currency: z.enum(CURRENCIES).default('NGN'),
  items: z.array(itemIn).min(1, 'Add at least one line').max(100), vatRate: z.coerce.number().min(0).max(100).default(7.5),
  notes: z.string().max(1500).optional(), terms: z.string().max(1500).optional(), reason: z.string().max(300).optional(), againstInvoiceId: oidStr.optional(),
  rateSource: z.enum(['database', 'manual']).optional(), exchangeRate: z.coerce.number().positive().optional(), rateOverrideReason: z.string().max(200).optional(),
});
const date = (s: any, d: Date) => { const x = s ? new Date(s) : d; if (isNaN(+x)) throw ApiError.badRequest('Enter valid dates.'); return x; };
const hist = (req: any, action: string, note?: string) => ({ byId: req.user.id, byName: req.user.name, action, note });

async function load(req: any, id?: string): Promise<any> {
  const d: any = await SalesDoc.findOne(excludeDeleted({ _id: id ?? req.params.id, organizationId: req.user.organizationId }));
  if (!d) throw ApiError.notFound('Document not found'); return d;
}
const docEmail = (d: any, client: any, message?: string) => renderEmail({ title: `${LABEL[d.type]} ${d.number}`, intro: message || `Please find ${LABEL[d.type].toLowerCase()} ${d.number} attached.`, body: kvTable([['Number', d.number], ['Date', fmtDate(d.issueDate)], ...(d.expiryDate ? [['Valid until', fmtDate(d.expiryDate)] as [string, string]] : []), ['Total', money(d.total, d.currency)]]) });

/* ============================================================ documents */
export const salesDocsRouter = Router();
salesDocsRouter.use(requireAuth);

salesDocsRouter.get('/', sales, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const { type, status, clientId, q } = req.query as Record<string, string>;
  const page = Math.max(1, Number(req.query.page) || 1); const limit = Math.min(100, Number(req.query.limit) || 25);
  const f: any = { organizationId: orgId }; if (type) f.type = type; if (status) f.status = status; if (clientId) f.clientId = clientId;
  if (q) { const re = new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); f.$or = [{ number: re }, { referenceNo: re }, { subject: re }]; }
  const [items, total] = await Promise.all([SalesDoc.find(excludeDeleted(f)).populate('clientId', 'name').sort('-issueDate -createdAt').skip((page - 1) * limit).limit(limit).select('-history -items').lean(), SalesDoc.countDocuments(excludeDeleted(f))]);
  res.json({ success: true, data: items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
}));

salesDocsRouter.post('/', sales, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const b = docBody.parse(req.body);
  if (!(await Client.findOne(excludeDeleted({ _id: b.clientId, organizationId: orgId })))) throw ApiError.badRequest('Client not found.');
  if (b.againstInvoiceId && b.type === 'credit_note') { const inv: any = await Invoice.findOne(excludeDeleted({ _id: b.againstInvoiceId, organizationId: orgId })); if (!inv) throw ApiError.badRequest('Invoice not found.'); if (String(inv.clientId) !== b.clientId) throw ApiError.badRequest('That invoice belongs to a different client.'); }
  const fx = await fxFor(orgId, b.currency, b.rateSource === 'manual' && b.exchangeRate ? { rate: b.exchangeRate, reason: b.rateOverrideReason || '' } : undefined);
  const issue = date(b.issueDate, new Date());
  const d: any = new SalesDoc({ ...b, organizationId: orgId, number: await nextNumber(orgId, PREFIX[b.type], { yearly: true, pad: 4 }), issueDate: issue, expiryDate: b.expiryDate ? date(b.expiryDate, issue) : b.type === 'estimate' ? new Date(issue.getTime() + 30 * 86400000) : undefined, exchangeRate: fx.exchangeRate, createdById: req.user!.id, status: 'draft', history: [hist(req, 'created')] });
  computeSalesDoc(d); await d.save();
  await audit(req, `${b.type}.created`, 'SalesDoc', String(d._id), { module: 'sales_documents', summary: `${d.number} · ${d.total} ${d.currency}` });
  res.status(201).json({ success: true, data: d });
}));

salesDocsRouter.get('/:id', sales, asyncHandler(async (req, res) => {
  const d: any = await SalesDoc.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })).populate('clientId', 'name email contacts').lean();
  if (!d) throw ApiError.notFound('Document not found'); res.json({ success: true, data: d });
}));

salesDocsRouter.put('/:id', sales, asyncHandler(async (req, res) => {
  const d = await load(req); if (d.status !== 'draft') throw ApiError.conflict('Only drafts can be edited.');
  const b = docBody.omit({ type: true }).parse(req.body);
  const fx = await fxFor(req.user!.organizationId, b.currency, b.rateSource === 'manual' && b.exchangeRate ? { rate: b.exchangeRate, reason: b.rateOverrideReason || '' } : undefined);
  Object.assign(d, { ...b, issueDate: date(b.issueDate, d.issueDate), expiryDate: b.expiryDate ? date(b.expiryDate, d.issueDate) : undefined, exchangeRate: fx.exchangeRate });
  d.history.push(hist(req, 'edited')); computeSalesDoc(d); await d.save(); res.json({ success: true, data: d });
}));

salesDocsRouter.delete('/:id', sales, asyncHandler(async (req, res) => {
  const d = await load(req); if (d.status !== 'draft') throw ApiError.conflict('Only drafts can be deleted. Void it instead.');
  d.isDeleted = true; d.deletedAt = new Date(); await d.save(); res.json({ success: true });
}));

salesDocsRouter.get('/:id/pdf', sales, asyncHandler(async (req, res) => {
  const d = await load(req); const client: any = await Client.findById(d.clientId).select('name contacts country');
  const buf = await salesDocPdf(d, client);
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${d.number}.pdf"`); res.send(buf);
}));

salesDocsRouter.post('/:id/send', sales, asyncHandler(async (req, res) => {
  const d = await load(req); if (d.type === 'credit_note' && d.status === 'draft') throw ApiError.conflict('Open the credit note first.');
  if (d.status === 'void') throw ApiError.conflict('This document is void.');
  const client: any = await Client.findById(d.clientId);
  const to: string[] = (Array.isArray(req.body?.to) && req.body.to.length ? req.body.to : (client?.contacts || []).map((c: any) => c.email).filter(Boolean)).filter((e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (!to.length) throw ApiError.badRequest('No valid recipient email. Add a client contact email or pass "to".');
  const m = docEmail(d, client, req.body?.message ? String(req.body.message).slice(0, 1000) : undefined);
  const result = await sendMail({ to, subject: `${LABEL[d.type]} ${d.number} from Global SJX Limited`, html: m.html, attachments: [{ filename: `${d.number}.pdf`, content: await salesDocPdf(d, client), contentType: 'application/pdf' }, ...(m.attachments || [])] });
  if (d.status === 'draft' && d.type === 'estimate') { d.status = 'sent'; d.sentAt = new Date(); }
  d.history.push(hist(req, result.delivered ? 'emailed' : 'email_attempted', to.join(', '))); await d.save();
  res.json({ success: true, data: d, delivered: result.delivered });
}));

salesDocsRouter.post('/:id/accept', sales, asyncHandler(async (req, res) => {
  const d = await load(req); if (d.type !== 'estimate' || !['draft', 'sent'].includes(d.status)) throw ApiError.conflict('Only an open estimate can be accepted.');
  d.status = 'accepted'; d.history.push(hist(req, 'accepted', req.body?.note)); await d.save(); res.json({ success: true, data: d });
}));
salesDocsRouter.post('/:id/decline', sales, asyncHandler(async (req, res) => {
  const d = await load(req); if (d.type !== 'estimate' || !['draft', 'sent'].includes(d.status)) throw ApiError.conflict('Only an open estimate can be declined.');
  d.status = 'declined'; d.history.push(hist(req, 'declined', req.body?.reason)); await d.save(); res.json({ success: true, data: d });
}));
salesDocsRouter.post('/:id/confirm', sales, asyncHandler(async (req, res) => {
  const d = await load(req); if (d.type !== 'sales_order' || d.status !== 'draft') throw ApiError.conflict('Only a draft sales order can be confirmed.');
  d.status = 'open'; d.history.push(hist(req, 'confirmed')); await d.save(); res.json({ success: true, data: d });
}));

/** estimate → sales order, or estimate / sales order → draft invoice */
salesDocsRouter.post('/:id/convert', sales, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const d = await load(req); const to = String(req.body?.to || '');
  if (d.type === 'credit_note') throw ApiError.badRequest('Credit notes cannot be converted.');
  if (['invoiced', 'void', 'declined', 'expired'].includes(d.status)) throw ApiError.conflict(`A ${d.status} ${LABEL[d.type].toLowerCase()} cannot be converted.`);
  if (to === 'sales_order') {
    if (d.type !== 'estimate') throw ApiError.badRequest('Only estimates convert to sales orders.');
    if (d.salesOrderId) throw ApiError.conflict('This estimate already has a sales order.');
    const so: any = new SalesDoc({ type: 'sales_order', organizationId: orgId, number: await nextNumber(orgId, 'SO', { yearly: true, pad: 4 }), clientId: d.clientId, referenceNo: d.number, subject: d.subject, issueDate: new Date(), currency: d.currency, exchangeRate: d.exchangeRate, items: d.items.map((i: any) => ({ description: i.description, quantity: i.quantity, unitFee: i.unitFee })), vatRate: d.vatRate, notes: d.notes, terms: d.terms, status: 'open', estimateId: d._id, createdById: req.user!.id, history: [hist(req, 'created', `from ${d.number}`)] });
    computeSalesDoc(so); await so.save(); d.status = 'accepted'; d.salesOrderId = so._id; d.history.push(hist(req, 'converted', `to sales order ${so.number}`)); await d.save();
    return res.status(201).json({ success: true, data: so });
  }
  if (to !== 'invoice') throw ApiError.badRequest('Choose what to convert to: "invoice" or "sales_order".');
  if (d.invoiceId) throw ApiError.conflict('An invoice was already created from this document.');
  const bankAccountId = req.body?.bankAccountId || (await defaultCollectionBank(orgId)); if (!bankAccountId) throw ApiError.badRequest('Choose a bank account for payment (none is approved yet).');
  const issue = new Date();
  const inv: any = await createDraftInvoice(orgId, { id: req.user!.id, name: req.user!.name }, { clientId: String(d.clientId), bankAccountId, currency: d.currency, vatRate: d.vatRate, items: d.items.map((i: any) => ({ description: i.description, quantity: i.quantity, unitFee: i.unitFee })), issueDate: issue, referenceNo: d.number, notes: d.notes, invoiceType: req.body?.invoiceType }, { sourceDocId: d._id });
  d.status = 'invoiced'; d.invoiceId = inv._id; d.invoiceNo = inv.invoiceNo; d.history.push(hist(req, 'converted', `to invoice ${inv.invoiceNo}`)); await d.save();
  await audit(req, `${d.type}.converted`, 'SalesDoc', String(d._id), { module: 'sales_documents', summary: `${d.number} → ${inv.invoiceNo}` });
  res.status(201).json({ success: true, data: inv });
}));

salesDocsRouter.post('/:id/void', sales, asyncHandler(async (req, res) => {
  const d = await load(req); if (!req.body?.reason) throw ApiError.badRequest('A reason is required to void a document.');
  if (['void', 'invoiced'].includes(d.status)) throw ApiError.conflict(`A ${d.status} document cannot be voided.`);
  if (d.type === 'credit_note') {
    if (d.status === 'draft') throw ApiError.conflict('Delete a draft credit note instead.');
    if (d.applications.length || d.refunds.length) throw ApiError.conflict('This credit note has been applied or refunded and cannot be voided.');
    if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can void a credit note.');
    await safely('reverse credit note', () => reverseBySource(req.user!.organizationId, `creditnote:${d._id}`, req.user!.id));
  }
  d.status = 'void'; d.history.push(hist(req, 'void', String(req.body.reason).slice(0, 300))); await d.save();
  await audit(req, `${d.type}.voided`, 'SalesDoc', String(d._id), { module: 'sales_documents', severity: 'medium', summary: `${d.number}: ${req.body.reason}` });
  res.json({ success: true, data: d });
}));

/* ------------------------------------------------------ credit notes */
salesDocsRouter.post('/:id/open', sales, asyncHandler(async (req, res) => {
  if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can approve a credit note.');
  const d = await load(req); if (d.type !== 'credit_note' || d.status !== 'draft') throw ApiError.conflict('Only a draft credit note can be opened.');
  if (env.fourEyes && String(d.createdById) === req.user!.id) throw ApiError.forbidden('Four-eyes control: the creator cannot approve their own credit note.');
  d.status = 'open'; d.approvedById = req.user!.id; d.history.push(hist(req, 'opened')); computeSalesDoc(d); await d.save();
  await safely('post credit note', () => postCreditNote(d, req.user!.id));
  await audit(req, 'credit_note.opened', 'SalesDoc', String(d._id), { module: 'sales_documents', severity: 'high', summary: `${d.number} · ${d.total} ${d.currency}` });
  res.json({ success: true, data: d });
}));

salesDocsRouter.post('/:id/apply', sales, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const b = z.object({ invoiceId: oidStr, amount: z.coerce.number().positive() }).parse(req.body);
  const d = await load(req); if (d.type !== 'credit_note' || d.status !== 'open') throw ApiError.conflict('Only an open credit note can be applied.');
  const inv: any = await Invoice.findOne(excludeDeleted({ _id: b.invoiceId, organizationId: orgId })); if (!inv) throw ApiError.notFound('Invoice not found');
  if (String(inv.clientId) !== String(d.clientId)) throw ApiError.badRequest('The invoice belongs to a different client.');
  if (inv.currency !== d.currency) throw ApiError.badRequest(`The invoice is in ${inv.currency} but the credit note is in ${d.currency}.`);
  if (!['approved', 'sent', 'partially_paid'].includes(inv.status)) throw ApiError.conflict('Credits can only be applied to approved, sent or part-paid invoices.');
  const amount = round2(b.amount);
  if (amount > round2(d.unapplied) + 0.005) throw ApiError.badRequest(`Only ${d.unapplied} of this credit note is left.`);
  if (amount > round2(inv.balance) + 0.005) throw ApiError.badRequest(`The invoice balance is only ${inv.balance}.`);
  inv.creditsApplied.push({ creditNoteId: d._id, creditNoteNo: d.number, amount, appliedOn: new Date(), byId: req.user!.id }); computeInvoice(inv);
  if (inv.balance <= 0.005) { inv.status = 'paid'; inv.paidAt = new Date(); } else if (inv.status !== 'sent' || inv.amountPaid + inv.creditTotal > 0) inv.status = inv.status === 'sent' || inv.status === 'approved' ? 'partially_paid' : inv.status;
  inv.history.push({ byId: req.user!.id, byName: req.user!.name, action: 'credit_applied', note: `${d.number}: ${amount}` }); await inv.save();
  d.applications.push({ invoiceId: inv._id, invoiceNo: inv.invoiceNo, amount, appliedOn: new Date(), byId: req.user!.id }); computeSalesDoc(d);
  if (d.unapplied <= 0.005) d.status = 'closed'; d.history.push(hist(req, 'applied', `${amount} to ${inv.invoiceNo}`)); await d.save();
  await audit(req, 'credit_note.applied', 'SalesDoc', String(d._id), { module: 'sales_documents', severity: 'medium', summary: `${d.number} → ${inv.invoiceNo}: ${amount}` });
  res.json({ success: true, data: d, invoice: { _id: inv._id, status: inv.status, balance: inv.balance } });
}));

salesDocsRouter.post('/:id/refund', sales, asyncHandler(async (req, res) => {
  if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can refund a credit note.');
  const b = z.object({ amount: z.coerce.number().positive(), date: z.string().optional(), method: z.enum(['bank_transfer', 'cash', 'cheque', 'other']).default('bank_transfer'), bankAccountId: oidStr.optional(), reference: z.string().max(100).optional() }).parse(req.body);
  const d = await load(req); if (d.type !== 'credit_note' || d.status !== 'open') throw ApiError.conflict('Only an open credit note can be refunded.');
  const amount = round2(b.amount); if (amount > round2(d.unapplied) + 0.005) throw ApiError.badRequest(`Only ${d.unapplied} of this credit note is left.`);
  if (b.bankAccountId && !(await BankAccount.findOne(excludeDeleted({ _id: b.bankAccountId, organizationId: req.user!.organizationId })))) throw ApiError.badRequest('Bank account not found.');
  d.refunds.push({ amount, date: date(b.date, new Date()), method: b.method, bankAccountId: b.bankAccountId, reference: b.reference, byId: req.user!.id }); computeSalesDoc(d);
  if (d.unapplied <= 0.005) d.status = 'closed'; d.history.push(hist(req, 'refunded', `${amount}${b.reference ? ` · ${b.reference}` : ''}`)); await d.save();
  const refund: any = d.refunds[d.refunds.length - 1]; await safely('post credit note refund', () => postCreditNoteRefund(d, refund, req.user!.id));
  await audit(req, 'credit_note.refunded', 'SalesDoc', String(d._id), { module: 'sales_documents', severity: 'high', summary: `${d.number}: ${amount} refunded` });
  res.json({ success: true, data: d });
}));

/* ================================================== recurring invoices */
export const recurringRouter = Router();
recurringRouter.use(requireAuth);
const recBody = z.object({
  name: z.string().trim().min(2).max(120), clientId: oidStr, bankAccountId: oidStr, invoiceType: z.string().max(60).optional(), currency: z.enum(CURRENCIES).default('NGN'),
  items: z.array(itemIn).min(1).max(100), vatRate: z.coerce.number().min(0).max(100).default(7.5), whtRate: z.coerce.number().min(0).max(100).default(0), notes: z.string().max(1500).optional(),
  termsDays: z.coerce.number().int().min(0).max(365).default(30), frequency: z.enum(['weekly', 'monthly', 'quarterly', 'yearly']), interval: z.coerce.number().int().min(1).max(24).default(1),
  startDate: z.string(), endDate: z.string().nullable().optional(), maxRuns: z.coerce.number().int().min(1).max(1000).nullable().optional(), autoSubmit: z.boolean().default(false),
});

recurringRouter.get('/', sales, asyncHandler(async (req, res) => {
  const f: any = { organizationId: req.user!.organizationId }; if (req.query.status) f.status = String(req.query.status);
  res.json({ success: true, data: await RecurringInvoice.find(excludeDeleted(f)).populate('clientId', 'name').sort('nextRunAt').lean() });
}));
recurringRouter.get('/:id', sales, asyncHandler(async (req, res) => {
  const r: any = await RecurringInvoice.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })).populate('clientId', 'name').lean(); if (!r) throw ApiError.notFound('Not found');
  const invoices = await Invoice.find(excludeDeleted({ organizationId: req.user!.organizationId, recurringId: r._id })).select('invoiceNo status total currency issueDate').sort('-issueDate').limit(50).lean();
  res.json({ success: true, data: { ...r, invoices } });
}));
recurringRouter.post('/', sales, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const b = recBody.parse(req.body);
  if (!(await Client.findOne(excludeDeleted({ _id: b.clientId, organizationId: orgId })))) throw ApiError.badRequest('Client not found.');
  const bank: any = await BankAccount.findOne(excludeDeleted({ _id: b.bankAccountId, organizationId: orgId })); if (!bank || bank.status !== 'active') throw ApiError.badRequest('Choose an approved, active bank account.');
  const start = date(b.startDate, new Date()); const end = b.endDate ? date(b.endDate, start) : undefined; if (end && end < start) throw ApiError.badRequest('The end date cannot be before the start date.');
  const r: any = await RecurringInvoice.create({ ...b, organizationId: orgId, startDate: start, endDate: end, nextRunAt: start, createdById: req.user!.id, status: 'active' });
  await audit(req, 'recurring_invoice.created', 'RecurringInvoice', String(r._id), { module: 'sales_documents', summary: `${r.name} · ${r.frequency}` });
  res.status(201).json({ success: true, data: r });
}));
recurringRouter.put('/:id', sales, asyncHandler(async (req, res) => {
  const r: any = await RecurringInvoice.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })); if (!r) throw ApiError.notFound('Not found');
  const b = recBody.partial().parse(req.body);
  const { startDate, endDate, ...rest } = b; Object.assign(r, rest);
  if (endDate !== undefined) r.endDate = endDate ? new Date(endDate) : undefined;
  if (startDate && r.runCount === 0) { r.startDate = new Date(startDate); r.nextRunAt = r.startDate; }
  if (b.frequency || b.interval) { const base = r.lastRunAt ? (r.nextRunAt ? addInterval(r.nextRunAt, r.frequency, 0) : r.startDate) : r.startDate; if (r.runCount === 0) r.nextRunAt = r.startDate; else r.nextRunAt = r.nextRunAt || base; }
  await r.save(); res.json({ success: true, data: r });
}));
for (const [path, status] of [['stop', 'stopped'], ['resume', 'active']] as const) {
  recurringRouter.post(`/:id/${path}`, sales, asyncHandler(async (req, res) => {
    const r: any = await RecurringInvoice.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })); if (!r) throw ApiError.notFound('Not found');
    if (r.status === 'completed') throw ApiError.conflict('This schedule has finished.');
    r.status = status; if (status === 'active' && (!r.nextRunAt || r.nextRunAt < new Date(Date.now() - 86400000))) r.nextRunAt = new Date(); await r.save(); res.json({ success: true, data: r });
  }));
}
recurringRouter.post('/:id/run-now', sales, asyncHandler(async (req, res) => {
  const r: any = await RecurringInvoice.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })); if (!r) throw ApiError.notFound('Not found');
  if (r.status !== 'active') throw ApiError.conflict('Only active schedules can be run.');
  const inv = await runRecurringOnce(r); res.status(201).json({ success: true, data: inv });
}));
recurringRouter.delete('/:id', sales, asyncHandler(async (req, res) => {
  const r: any = await RecurringInvoice.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })); if (!r) throw ApiError.notFound('Not found');
  r.isDeleted = true; r.deletedAt = new Date(); r.status = 'stopped'; await r.save(); res.json({ success: true });
}));
recurringRouter.post('/run-due', sales, asyncHandler(async (req, res) => {
  if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can run this.');
  res.json({ success: true, data: await runDueRecurring(req.user!.organizationId) });
}));

/* ======================================================== receivables */
export const receivablesRouter = Router();
receivablesRouter.use(requireAuth);
receivablesRouter.get('/aging', requireModule('financial_reports', 'invoices'), asyncHandler(async (req, res) => {
  const asOf = req.query.asOf ? new Date(String(req.query.asOf)) : new Date(); if (isNaN(+asOf)) throw ApiError.badRequest('Invalid date');
  const d = await receivablesAging(req.user!.organizationId, asOf);
  if (req.query.format === 'csv') { res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', 'attachment; filename="receivables-aging.csv"'); return res.send(toCsv([{ key: 'client', label: 'Client' }, { key: 'current', label: 'Current' }, { key: 'd1_30', label: '1-30' }, { key: 'd31_60', label: '31-60' }, { key: 'd61_90', label: '61-90' }, { key: 'd90_plus', label: '90+' }, { key: 'total', label: 'Total' }], [...d.rows, { client: 'TOTAL', ...d.totals }])); }
  res.json({ success: true, data: d });
}));
/** Every payment recorded on any invoice, newest first (Zoho "customer payments"). */
receivablesRouter.get('/payments', requireModule('invoices'), asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const from = req.query.from ? new Date(String(req.query.from)) : undefined; let to = req.query.to ? new Date(String(req.query.to)) : undefined; if (to && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to))) to = new Date(to.getTime() + 86400000 - 1);
  const invs: any[] = await Invoice.find(excludeDeleted({ organizationId: orgId, 'payments.0': { $exists: true } })).populate('clientId', 'name').select('invoiceNo clientId currency payments').lean();
  const rows: any[] = [];
  for (const i of invs) for (const p of i.payments) { const t = new Date(p.paidOn); if ((from && t < from) || (to && t > to)) continue; rows.push({ invoiceId: String(i._id), invoiceNo: i.invoiceNo, client: i.clientId?.name, currency: i.currency, amount: p.amount, whtDeducted: p.whtDeducted || 0, paidOn: p.paidOn, method: p.method, reference: p.reference, hasReceipt: !!p.receipt?.url }); }
  rows.sort((a, b) => +new Date(b.paidOn) - +new Date(a.paidOn));
  res.json({ success: true, data: rows.slice(0, 500), total: rows.length });
}));
