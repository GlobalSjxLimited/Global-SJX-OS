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
import { Vendor } from '../models/Vendor';
import { BankAccount, CURRENCIES, round2 } from '../models/Finance';
import { Bill, PurchaseDoc, computeBill, computePurchaseDoc, PURCHASE_DOC_TYPES } from '../models/Purchase';
import { fxFor } from './finance.routes';
import { purchaseDocPdf } from '../services/pdf.service';
import { sendMail } from '../services/email.service';
import { renderEmail, kvTable, money, fmtDate } from '../services/mail.templates';
import { postBill, postBillPayment, postVendorCredit, postVendorCreditRefund, reverseBySource, safely, CATEGORY_ACCOUNT } from '../services/ledger.service';

const purchases = requireModule('purchases');
const LEADERS = ['finance', 'coo', 'ceo', 'super_admin'];
const oidStr = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');
const date = (s: any, d: Date) => { const x = s ? new Date(s) : d; if (isNaN(+x)) throw ApiError.badRequest('Enter valid dates.'); return x; };
const hist = (req: any, action: string, note?: string) => ({ byId: req.user.id, byName: req.user.name, action, note });
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);
const CATEGORIES = Object.keys(CATEGORY_ACCOUNT);

const lineIn = z.object({
  description: z.string().trim().min(1, 'Every line needs a description').max(400),
  category: z.string().refine((c) => CATEGORIES.includes(c), 'Unknown expense category').default('Other'),
  quantity: z.coerce.number().min(0).max(1e9).default(1), unitPrice: z.coerce.number().min(0).max(1e13).default(0),
});
const fxIn = { rateSource: z.enum(['database', 'manual']).optional(), exchangeRate: z.coerce.number().positive().optional(), rateOverrideReason: z.string().max(200).optional() };
const billBody = z.object({
  vendorId: oidStr, vendorBillNo: z.string().trim().max(100).optional(), purchaseOrderId: oidStr.optional(), issueDate: z.string().optional(), dueDate: z.string().optional(),
  termsDays: z.coerce.number().int().min(0).max(365).default(30), currency: z.enum(CURRENCIES).default('NGN'), items: z.array(lineIn).min(1, 'Add at least one line').max(100),
  vatRate: z.coerce.number().min(0).max(100).default(7.5), whtRate: z.coerce.number().min(0).max(100).default(0), notes: z.string().max(1500).optional(), ...fxIn,
});

async function vendorOf(orgId: string, id: string) { const v: any = await Vendor.findOne(excludeDeleted({ _id: id, organizationId: orgId })); if (!v) throw ApiError.badRequest('Vendor not found.'); return v; }
async function loadBill(req: any): Promise<any> { const b: any = await Bill.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user.organizationId })); if (!b) throw ApiError.notFound('Bill not found'); return b; }

/** Shared by the bill form and "convert purchase order to bill". */
export async function createDraftBill(orgId: string, user: { id: string; name?: string }, body: any, extra: Record<string, any> = {}) {
  const b = billBody.parse(body); await vendorOf(orgId, b.vendorId);
  if (b.vendorBillNo && (await Bill.findOne(excludeDeleted({ organizationId: orgId, vendorId: b.vendorId, vendorBillNo: b.vendorBillNo, status: { $ne: 'void' } })))) throw ApiError.conflict(`A bill with the supplier number ${b.vendorBillNo} already exists for this vendor.`);
  const fx = await fxFor(orgId, b.currency, b.rateSource === 'manual' && b.exchangeRate ? { rate: b.exchangeRate, reason: b.rateOverrideReason || '' } : undefined);
  const issue = date(b.issueDate, new Date()); const due = b.dueDate ? date(b.dueDate, issue) : addDays(issue, b.termsDays);
  if (due < issue) throw ApiError.badRequest('The due date cannot be before the issue date.');
  const bill: any = new Bill({ ...b, organizationId: orgId, billNo: await nextNumber(orgId, 'BILL', { yearly: true, pad: 4 }), issueDate: issue, dueDate: due, exchangeRate: fx.exchangeRate, createdById: user.id, ...extra, history: [{ byId: user.id, byName: user.name, action: 'created' }] });
  computeBill(bill); await bill.save(); return bill;
}

/* ================================================================ bills */
export const billsRouter = Router();
billsRouter.use(requireAuth);

billsRouter.get('/', purchases, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const { status, vendorId, q, overdue } = req.query as Record<string, string>;
  const page = Math.max(1, Number(req.query.page) || 1); const limit = Math.min(100, Number(req.query.limit) || 25);
  const f: any = { organizationId: orgId }; if (status) f.status = status; if (vendorId) f.vendorId = vendorId;
  if (overdue === 'true') { f.status = { $in: ['approved', 'partially_paid'] }; f.dueDate = { $lt: new Date() }; }
  if (q) { const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); f.$or = [{ billNo: rx }, { vendorBillNo: rx }]; }
  const [rows, total] = await Promise.all([Bill.find(excludeDeleted(f)).populate('vendorId', 'name').sort('-issueDate -createdAt').skip((page - 1) * limit).limit(limit).select('-history').lean(), Bill.countDocuments(excludeDeleted(f))]);
  res.json({ success: true, data: rows, pagination: { page, pages: Math.ceil(total / limit), total } });
}));

billsRouter.post('/', purchases, asyncHandler(async (req, res) => {
  const bill = await createDraftBill(req.user!.organizationId, { id: req.user!.id, name: req.user!.name }, req.body);
  await audit(req, 'bill.created', 'Bill', String(bill._id), { module: 'purchases', summary: `${bill.billNo} · ${bill.total} ${bill.currency}` });
  res.status(201).json({ success: true, data: bill });
}));

billsRouter.get('/:id', purchases, asyncHandler(async (req, res) => {
  const b: any = await Bill.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })).populate('vendorId', 'name email contacts').lean(); if (!b) throw ApiError.notFound('Bill not found');
  res.json({ success: true, data: b });
}));

billsRouter.put('/:id', purchases, asyncHandler(async (req, res) => {
  const bill = await loadBill(req); if (bill.status !== 'draft') throw ApiError.conflict('Only a draft bill can be edited. Void it or issue a vendor credit instead.');
  const b = billBody.parse(req.body); await vendorOf(req.user!.organizationId, b.vendorId);
  if (b.vendorBillNo && (await Bill.findOne(excludeDeleted({ organizationId: req.user!.organizationId, vendorId: b.vendorId, vendorBillNo: b.vendorBillNo, status: { $ne: 'void' }, _id: { $ne: bill._id } })))) throw ApiError.conflict(`A bill with the supplier number ${b.vendorBillNo} already exists for this vendor.`);
  const issue = date(b.issueDate, bill.issueDate); const due = b.dueDate ? date(b.dueDate, issue) : addDays(issue, b.termsDays); if (due < issue) throw ApiError.badRequest('The due date cannot be before the issue date.');
  if (b.currency !== bill.currency) { const fx = await fxFor(req.user!.organizationId, b.currency, b.rateSource === 'manual' && b.exchangeRate ? { rate: b.exchangeRate, reason: b.rateOverrideReason || '' } : undefined); bill.exchangeRate = fx.exchangeRate; }
  Object.assign(bill, { vendorId: b.vendorId, vendorBillNo: b.vendorBillNo, currency: b.currency, items: b.items, vatRate: b.vatRate, whtRate: b.whtRate, notes: b.notes, issueDate: issue, dueDate: due });
  computeBill(bill); bill.history.push(hist(req, 'edited')); await bill.save();
  res.json({ success: true, data: bill });
}));

billsRouter.delete('/:id', purchases, asyncHandler(async (req, res) => {
  const bill = await loadBill(req); if (bill.status !== 'draft') throw ApiError.conflict('Only a draft bill can be deleted. Void it instead.');
  bill.isDeleted = true; bill.deletedAt = new Date(); bill.deletedById = req.user!.id; await bill.save();
  await audit(req, 'bill.deleted', 'Bill', String(bill._id), { module: 'purchases', summary: bill.billNo });
  res.json({ success: true });
}));

billsRouter.post('/:id/submit', purchases, asyncHandler(async (req, res) => {
  const bill = await loadBill(req); if (bill.status !== 'draft') throw ApiError.conflict('Only a draft bill can be submitted.');
  if (bill.total <= 0) throw ApiError.badRequest('A bill needs a total above zero.');
  bill.status = 'pending_approval'; bill.history.push(hist(req, 'submitted')); await bill.save(); res.json({ success: true, data: bill });
}));

billsRouter.post('/:id/reject', purchases, asyncHandler(async (req, res) => {
  if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can send a bill back.');
  const bill = await loadBill(req); if (bill.status !== 'pending_approval') throw ApiError.conflict('Only a bill awaiting approval can be sent back.');
  if (!req.body?.reason) throw ApiError.badRequest('Say why it is being sent back.');
  bill.status = 'draft'; bill.history.push(hist(req, 'sent_back', String(req.body.reason).slice(0, 300))); await bill.save(); res.json({ success: true, data: bill });
}));

billsRouter.post('/:id/approve', purchases, asyncHandler(async (req, res) => {
  if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can approve a bill.');
  const bill = await loadBill(req); if (bill.status !== 'pending_approval') throw ApiError.conflict('Only a submitted bill can be approved.');
  if (env.fourEyes && String(bill.createdById) === req.user!.id) throw ApiError.forbidden('Four-eyes control: the creator cannot approve their own bill.');
  bill.status = 'approved'; bill.approvedById = req.user!.id; bill.approvedAt = new Date(); bill.history.push(hist(req, 'approved')); await bill.save();
  await safely('post bill', () => postBill(bill, req.user!.id));
  await audit(req, 'bill.approved', 'Bill', String(bill._id), { module: 'purchases', severity: 'high', summary: `${bill.billNo} · ${bill.total} ${bill.currency}` });
  res.json({ success: true, data: bill });
}));

billsRouter.post('/:id/payments', purchases, asyncHandler(async (req, res) => {
  if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can record a supplier payment.');
  const b = z.object({ amount: z.coerce.number().positive(), whtDeducted: z.coerce.number().min(0).optional(), paidOn: z.string().optional(), method: z.enum(['bank_transfer', 'cash', 'cheque', 'other']).default('bank_transfer'), bankAccountId: oidStr.optional(), reference: z.string().max(100).optional() }).parse(req.body);
  const bill = await loadBill(req); if (!['approved', 'partially_paid'].includes(bill.status)) throw ApiError.conflict('Payments can only be recorded on approved bills.');
  const amount = round2(b.amount); if (amount > round2(bill.balance) + 0.005) throw ApiError.badRequest(`The bill balance is only ${bill.balance}.`);
  // default: withhold WHT in proportion to what this payment settles
  const wht = round2(b.whtDeducted ?? (bill.total > 0 ? (amount / bill.total) * bill.whtAmount : 0)); if (wht > amount) throw ApiError.badRequest('Withholding tax cannot exceed the amount settled.');
  if (b.bankAccountId && !(await BankAccount.findOne(excludeDeleted({ _id: b.bankAccountId, organizationId: req.user!.organizationId })))) throw ApiError.badRequest('Bank account not found.');
  bill.payments.push({ amount, whtDeducted: wht, paidOn: date(b.paidOn, new Date()), method: b.method, bankAccountId: b.bankAccountId, reference: b.reference, byId: req.user!.id }); computeBill(bill);
  if (bill.balance <= 0.005) { bill.status = 'paid'; bill.paidAt = new Date(); } else bill.status = 'partially_paid';
  bill.history.push(hist(req, 'payment', `${amount}${wht ? ` (WHT ${wht})` : ''}${b.reference ? ` · ${b.reference}` : ''}`)); await bill.save();
  const pay: any = bill.payments[bill.payments.length - 1]; await safely('post bill payment', () => postBillPayment(bill, pay, req.user!.id));
  await audit(req, 'bill.payment', 'Bill', String(bill._id), { module: 'purchases', severity: 'high', summary: `${bill.billNo}: ${amount} paid` });
  res.status(201).json({ success: true, data: bill });
}));

billsRouter.post('/:id/void', purchases, asyncHandler(async (req, res) => {
  if (!req.body?.reason) throw ApiError.badRequest('A reason is required to void a bill.');
  const bill = await loadBill(req); if (bill.status === 'void') throw ApiError.conflict('Already void.');
  if (bill.payments.length || bill.creditsApplied.length) throw ApiError.conflict('This bill has payments or credits against it and cannot be voided.');
  if (bill.status !== 'draft' && bill.status !== 'pending_approval' && !LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can void an approved bill.');
  if (bill.status === 'approved') await safely('reverse bill', () => reverseBySource(req.user!.organizationId, `bill:${bill._id}`, req.user!.id));
  bill.status = 'void'; bill.history.push(hist(req, 'void', String(req.body.reason).slice(0, 300))); await bill.save();
  if (bill.purchaseOrderId) { const po: any = await PurchaseDoc.findOne({ _id: bill.purchaseOrderId, organizationId: req.user!.organizationId }); if (po && po.status === 'billed') { po.status = 'received'; po.billId = undefined; po.billNo = undefined; await po.save(); } }
  await audit(req, 'bill.voided', 'Bill', String(bill._id), { module: 'purchases', severity: 'medium', summary: `${bill.billNo}: ${req.body.reason}` });
  res.json({ success: true, data: bill });
}));

/* ======================================== purchase orders & vendor credits */
export const purchaseDocsRouter = Router();
purchaseDocsRouter.use(requireAuth);
const LABEL: Record<string, string> = { purchase_order: 'Purchase order', vendor_credit: 'Vendor credit' };
const PREFIX: Record<string, string> = { purchase_order: 'PO', vendor_credit: 'VC' };
const docBody = z.object({
  type: z.enum(PURCHASE_DOC_TYPES), vendorId: oidStr, referenceNo: z.string().max(100).optional(), issueDate: z.string().optional(), expectedDate: z.string().nullable().optional(),
  currency: z.enum(CURRENCIES).default('NGN'), items: z.array(lineIn).min(1, 'Add at least one line').max(100), vatRate: z.coerce.number().min(0).max(100).default(7.5),
  notes: z.string().max(1500).optional(), reason: z.string().max(300).optional(), againstBillId: oidStr.optional(), ...fxIn,
});
async function loadDoc(req: any): Promise<any> { const d: any = await PurchaseDoc.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user.organizationId })); if (!d) throw ApiError.notFound('Document not found'); return d; }

purchaseDocsRouter.get('/', purchases, asyncHandler(async (req, res) => {
  const { type, status, vendorId, q } = req.query as Record<string, string>; const page = Math.max(1, Number(req.query.page) || 1); const limit = Math.min(100, Number(req.query.limit) || 25);
  const f: any = { organizationId: req.user!.organizationId }; if (type) f.type = type; if (status) f.status = status; if (vendorId) f.vendorId = vendorId;
  if (q) f.number = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const [rows, total] = await Promise.all([PurchaseDoc.find(excludeDeleted(f)).populate('vendorId', 'name').sort('-issueDate -createdAt').skip((page - 1) * limit).limit(limit).select('-history').lean(), PurchaseDoc.countDocuments(excludeDeleted(f))]);
  res.json({ success: true, data: rows, pagination: { page, pages: Math.ceil(total / limit), total } });
}));

purchaseDocsRouter.post('/', purchases, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const b = docBody.parse(req.body); await vendorOf(orgId, b.vendorId);
  if (b.againstBillId && b.type === 'vendor_credit') { const bill: any = await Bill.findOne(excludeDeleted({ _id: b.againstBillId, organizationId: orgId })); if (!bill) throw ApiError.badRequest('Bill not found.'); if (String(bill.vendorId) !== b.vendorId) throw ApiError.badRequest('That bill belongs to a different vendor.'); }
  const fx = await fxFor(orgId, b.currency, b.rateSource === 'manual' && b.exchangeRate ? { rate: b.exchangeRate, reason: b.rateOverrideReason || '' } : undefined);
  const d: any = new PurchaseDoc({ ...b, organizationId: orgId, number: await nextNumber(orgId, PREFIX[b.type], { yearly: true, pad: 4 }), issueDate: date(b.issueDate, new Date()), expectedDate: b.expectedDate ? date(b.expectedDate, new Date()) : undefined, exchangeRate: fx.exchangeRate, createdById: req.user!.id, history: [hist(req, 'created')] });
  computePurchaseDoc(d); await d.save();
  await audit(req, `${b.type}.created`, 'PurchaseDoc', String(d._id), { module: 'purchases', summary: `${d.number} · ${d.total} ${d.currency}` });
  res.status(201).json({ success: true, data: d });
}));

purchaseDocsRouter.get('/:id', purchases, asyncHandler(async (req, res) => {
  const d: any = await PurchaseDoc.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })).populate('vendorId', 'name email contacts').lean(); if (!d) throw ApiError.notFound('Document not found');
  res.json({ success: true, data: d });
}));

purchaseDocsRouter.put('/:id', purchases, asyncHandler(async (req, res) => {
  const d = await loadDoc(req); if (d.status !== 'draft') throw ApiError.conflict('Only drafts can be edited.');
  const b = docBody.parse({ ...req.body, type: d.type }); await vendorOf(req.user!.organizationId, b.vendorId);
  Object.assign(d, { vendorId: b.vendorId, referenceNo: b.referenceNo, issueDate: date(b.issueDate, d.issueDate), expectedDate: b.expectedDate ? date(b.expectedDate, new Date()) : undefined, items: b.items, vatRate: b.vatRate, notes: b.notes, reason: b.reason, againstBillId: b.againstBillId });
  if (b.currency !== d.currency) { const fx = await fxFor(req.user!.organizationId, b.currency); d.currency = b.currency; d.exchangeRate = fx.exchangeRate; }
  computePurchaseDoc(d); d.history.push(hist(req, 'edited')); await d.save(); res.json({ success: true, data: d });
}));

purchaseDocsRouter.delete('/:id', purchases, asyncHandler(async (req, res) => {
  const d = await loadDoc(req); if (d.status !== 'draft') throw ApiError.conflict('Only drafts can be deleted. Void it instead.');
  d.isDeleted = true; d.deletedAt = new Date(); d.deletedById = req.user!.id; await d.save(); res.json({ success: true });
}));

purchaseDocsRouter.get('/:id/pdf', purchases, asyncHandler(async (req, res) => {
  const d = await loadDoc(req); const v: any = await Vendor.findById(d.vendorId).lean(); const buf = await purchaseDocPdf(d, v);
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${d.number}.pdf"`); res.send(buf);
}));

/* ---- purchase orders */
purchaseDocsRouter.post('/:id/approve', purchases, asyncHandler(async (req, res) => {
  if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can approve a purchase order.');
  const d = await loadDoc(req); if (d.type !== 'purchase_order' || d.status !== 'draft') throw ApiError.conflict('Only a draft purchase order can be approved.');
  if (env.fourEyes && String(d.createdById) === req.user!.id) throw ApiError.forbidden('Four-eyes control: the creator cannot approve their own purchase order.');
  d.status = 'approved'; d.approvedById = req.user!.id; d.history.push(hist(req, 'approved')); await d.save();
  await audit(req, 'purchase_order.approved', 'PurchaseDoc', String(d._id), { module: 'purchases', severity: 'medium', summary: `${d.number} · ${d.total} ${d.currency}` });
  res.json({ success: true, data: d });
}));

purchaseDocsRouter.post('/:id/send', purchases, asyncHandler(async (req, res) => {
  const d = await loadDoc(req); if (d.type !== 'purchase_order' || !['approved', 'sent'].includes(d.status)) throw ApiError.conflict('Approve the purchase order before sending it.');
  const v: any = await Vendor.findById(d.vendorId).lean(); const to = req.body?.to || v?.contacts?.find((c: any) => c.isPrimary)?.email || v?.contacts?.[0]?.email || v?.email;
  if (!to) throw ApiError.badRequest('This vendor has no email address. Add one on the vendor record.');
  const pdf = await purchaseDocPdf(d, v);
  const r = await sendMail({ to, subject: `Purchase order ${d.number} from Global SJX Limited`, html: renderEmail({ title: `Purchase order ${d.number}`, intro: 'Please find our purchase order attached. Kindly confirm receipt and the delivery date.', body: kvTable([['Number', d.number], ['Date', fmtDate(d.issueDate)], ['Total', money(d.total, d.currency)]]) }), attachments: [{ filename: `${d.number}.pdf`, content: pdf }] } as any);
  d.status = 'sent'; d.sentAt = new Date(); d.history.push(hist(req, 'sent', String(to))); await d.save();
  res.json({ success: true, data: d, delivered: r.delivered });
}));

purchaseDocsRouter.post('/:id/receive', purchases, asyncHandler(async (req, res) => {
  const d = await loadDoc(req); if (d.type !== 'purchase_order' || !['approved', 'sent'].includes(d.status)) throw ApiError.conflict('Only an approved or sent purchase order can be marked received.');
  d.status = 'received'; d.receivedAt = new Date(); d.history.push(hist(req, 'received')); await d.save(); res.json({ success: true, data: d });
}));

purchaseDocsRouter.post('/:id/convert', purchases, asyncHandler(async (req, res) => {
  const d = await loadDoc(req); if (d.type !== 'purchase_order') throw ApiError.badRequest('Only purchase orders can be converted to bills.');
  if (!['approved', 'sent', 'received'].includes(d.status)) throw ApiError.conflict(d.status === 'billed' ? 'This purchase order already has a bill.' : 'Approve the purchase order first.');
  const b = z.object({ vendorBillNo: z.string().max(100).optional(), dueDate: z.string().optional(), termsDays: z.coerce.number().int().min(0).max(365).optional() }).parse(req.body || {});
  const bill = await createDraftBill(req.user!.organizationId, { id: req.user!.id, name: req.user!.name }, {
    vendorId: String(d.vendorId), vendorBillNo: b.vendorBillNo, dueDate: b.dueDate, termsDays: b.termsDays ?? 30, currency: d.currency, vatRate: d.vatRate, notes: `From ${d.number}`, rateSource: undefined,
    items: d.items.map((i: any) => ({ description: i.description, category: i.category, quantity: i.quantity, unitPrice: i.unitPrice })),
  }, { purchaseOrderId: d._id, exchangeRate: d.exchangeRate });
  d.status = 'billed'; d.billId = bill._id; d.billNo = bill.billNo; d.history.push(hist(req, 'billed', bill.billNo)); await d.save();
  res.status(201).json({ success: true, data: bill, purchaseOrder: d });
}));

purchaseDocsRouter.post('/:id/void', purchases, asyncHandler(async (req, res) => {
  const d = await loadDoc(req); if (!req.body?.reason) throw ApiError.badRequest('A reason is required to void a document.');
  if (['void', 'billed'].includes(d.status)) throw ApiError.conflict(`A ${d.status} document cannot be voided.`);
  if (d.type === 'vendor_credit') {
    if (d.status === 'draft') throw ApiError.conflict('Delete a draft vendor credit instead.');
    if (d.applications.length || d.refunds.length) throw ApiError.conflict('This vendor credit has been applied or refunded and cannot be voided.');
    if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can void a vendor credit.');
    await safely('reverse vendor credit', () => reverseBySource(req.user!.organizationId, `vendorcredit:${d._id}`, req.user!.id));
  }
  d.status = 'void'; d.history.push(hist(req, 'void', String(req.body.reason).slice(0, 300))); await d.save();
  await audit(req, `${d.type}.voided`, 'PurchaseDoc', String(d._id), { module: 'purchases', severity: 'medium', summary: `${d.number}: ${req.body.reason}` });
  res.json({ success: true, data: d });
}));

/* ---- vendor credits */
purchaseDocsRouter.post('/:id/open', purchases, asyncHandler(async (req, res) => {
  if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can approve a vendor credit.');
  const d = await loadDoc(req); if (d.type !== 'vendor_credit' || d.status !== 'draft') throw ApiError.conflict('Only a draft vendor credit can be opened.');
  if (env.fourEyes && String(d.createdById) === req.user!.id) throw ApiError.forbidden('Four-eyes control: the creator cannot approve their own vendor credit.');
  d.status = 'open'; d.approvedById = req.user!.id; d.history.push(hist(req, 'opened')); computePurchaseDoc(d); await d.save();
  await safely('post vendor credit', () => postVendorCredit(d, req.user!.id));
  await audit(req, 'vendor_credit.opened', 'PurchaseDoc', String(d._id), { module: 'purchases', severity: 'high', summary: `${d.number} · ${d.total} ${d.currency}` });
  res.json({ success: true, data: d });
}));

purchaseDocsRouter.post('/:id/apply', purchases, asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const b = z.object({ billId: oidStr, amount: z.coerce.number().positive() }).parse(req.body);
  if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can apply a vendor credit.');
  const d = await loadDoc(req); if (d.type !== 'vendor_credit' || d.status !== 'open') throw ApiError.conflict('Only an open vendor credit can be applied.');
  const bill: any = await Bill.findOne(excludeDeleted({ _id: b.billId, organizationId: orgId })); if (!bill) throw ApiError.notFound('Bill not found');
  if (String(bill.vendorId) !== String(d.vendorId)) throw ApiError.badRequest('The bill belongs to a different vendor.');
  if (bill.currency !== d.currency) throw ApiError.badRequest(`The bill is in ${bill.currency} but the credit is in ${d.currency}.`);
  if (!['approved', 'partially_paid'].includes(bill.status)) throw ApiError.conflict('Credits can only be applied to approved or part-paid bills.');
  const amount = round2(b.amount);
  if (amount > round2(d.unapplied) + 0.005) throw ApiError.badRequest(`Only ${d.unapplied} of this credit is left.`);
  if (amount > round2(bill.balance) + 0.005) throw ApiError.badRequest(`The bill balance is only ${bill.balance}.`);
  bill.creditsApplied.push({ creditId: d._id, creditNo: d.number, amount, appliedOn: new Date(), byId: req.user!.id }); computeBill(bill);
  if (bill.balance <= 0.005) { bill.status = 'paid'; bill.paidAt = new Date(); } else bill.status = 'partially_paid';
  bill.history.push(hist(req, 'credit_applied', `${d.number}: ${amount}`)); await bill.save();
  d.applications.push({ billId: bill._id, billNo: bill.billNo, amount, appliedOn: new Date(), byId: req.user!.id }); computePurchaseDoc(d);
  if (d.unapplied <= 0.005) d.status = 'closed'; d.history.push(hist(req, 'applied', `${amount} to ${bill.billNo}`)); await d.save();
  await audit(req, 'vendor_credit.applied', 'PurchaseDoc', String(d._id), { module: 'purchases', severity: 'medium', summary: `${d.number} → ${bill.billNo}: ${amount}` });
  res.json({ success: true, data: d, bill: { _id: bill._id, status: bill.status, balance: bill.balance } });
}));

purchaseDocsRouter.post('/:id/refund', purchases, asyncHandler(async (req, res) => {
  if (!LEADERS.includes(req.user!.role)) throw ApiError.forbidden('Only finance leadership can record a supplier refund.');
  const b = z.object({ amount: z.coerce.number().positive(), date: z.string().optional(), method: z.enum(['bank_transfer', 'cash', 'cheque', 'other']).default('bank_transfer'), bankAccountId: oidStr.optional(), reference: z.string().max(100).optional() }).parse(req.body);
  const d = await loadDoc(req); if (d.type !== 'vendor_credit' || d.status !== 'open') throw ApiError.conflict('Only an open vendor credit can be refunded.');
  const amount = round2(b.amount); if (amount > round2(d.unapplied) + 0.005) throw ApiError.badRequest(`Only ${d.unapplied} of this credit is left.`);
  if (b.bankAccountId && !(await BankAccount.findOne(excludeDeleted({ _id: b.bankAccountId, organizationId: req.user!.organizationId })))) throw ApiError.badRequest('Bank account not found.');
  d.refunds.push({ amount, date: date(b.date, new Date()), method: b.method, bankAccountId: b.bankAccountId, reference: b.reference, byId: req.user!.id }); computePurchaseDoc(d);
  if (d.unapplied <= 0.005) d.status = 'closed'; d.history.push(hist(req, 'refunded', `${amount}${b.reference ? ` · ${b.reference}` : ''}`)); await d.save();
  const refund: any = d.refunds[d.refunds.length - 1]; await safely('post vendor refund', () => postVendorCreditRefund(d, refund, req.user!.id));
  await audit(req, 'vendor_credit.refunded', 'PurchaseDoc', String(d._id), { module: 'purchases', severity: 'high', summary: `${d.number}: ${amount} received` });
  res.json({ success: true, data: d });
}));

/* ============================================================== payables */
export const payablesRouter = Router();
payablesRouter.use(requireAuth);

payablesRouter.get('/aging', requireModule('financial_reports', 'purchases'), asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const asOf = req.query.asOf ? new Date(String(req.query.asOf)) : new Date(); if (isNaN(+asOf)) throw ApiError.badRequest('Invalid date');
  const bills: any[] = await Bill.find(excludeDeleted({ organizationId: orgId, status: { $in: ['approved', 'partially_paid'] }, issueDate: { $lte: asOf } })).select('billNo vendorBillNo vendorId currency exchangeRate balance dueDate').lean();
  const vendors: any[] = await Vendor.find({ _id: { $in: Array.from(new Set(bills.map((b) => String(b.vendorId)))) } }).select('name').lean(); const name = new Map(vendors.map((v) => [String(v._id), v.name]));
  const BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'] as const; const blank = () => ({ current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 });
  const rows = new Map<string, any>(); const totals: Record<string, number> = blank(); const detail: any[] = [];
  for (const b of bills) {
    const amt = round2((b.balance || 0) * (b.currency === 'NGN' ? 1 : b.exchangeRate || 1)); if (amt <= 0) continue;
    const days = Math.floor((asOf.getTime() - new Date(b.dueDate).getTime()) / 86400000); const k = days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90_plus';
    const id = String(b.vendorId); const r = rows.get(id) || { vendorId: id, vendor: name.get(id) || 'Unknown', ...blank() };
    r[k] = round2(r[k] + amt); r.total = round2(r.total + amt); rows.set(id, r); totals[k] = round2(totals[k] + amt); totals.total = round2(totals.total + amt);
    detail.push({ billId: String(b._id), billNo: b.billNo, vendorBillNo: b.vendorBillNo, vendor: r.vendor, dueDate: b.dueDate, daysPastDue: Math.max(days, 0), bucket: k, balanceNgn: amt, currency: b.currency });
  }
  const vcs: any[] = await PurchaseDoc.find(excludeDeleted({ organizationId: orgId, type: 'vendor_credit', status: 'open', unapplied: { $gt: 0 } })).select('unapplied currency exchangeRate').lean();
  const unappliedCredit = round2(vcs.reduce((s, c) => s + c.unapplied * (c.currency === 'NGN' ? 1 : c.exchangeRate || 1), 0));
  const data = { asOf, buckets: BUCKETS, rows: Array.from(rows.values()).sort((a, b) => b.total - a.total), totals, detail: detail.sort((a, b) => b.daysPastDue - a.daysPastDue), unappliedCredit };
  if (req.query.format === 'csv') { res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', 'attachment; filename="payables-aging.csv"'); return res.send(toCsv([{ key: 'vendor', label: 'Vendor' }, { key: 'current', label: 'Current' }, { key: 'd1_30', label: '1-30' }, { key: 'd31_60', label: '31-60' }, { key: 'd61_90', label: '61-90' }, { key: 'd90_plus', label: '90+' }, { key: 'total', label: 'Total' }], [...data.rows, { vendor: 'TOTAL', ...data.totals }])); }
  res.json({ success: true, data });
}));

payablesRouter.get('/payments', requireModule('purchases'), asyncHandler(async (req, res) => {
  const orgId = req.user!.organizationId; const from = req.query.from ? new Date(String(req.query.from)) : undefined; let to = req.query.to ? new Date(String(req.query.to)) : undefined; if (to && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to))) to = new Date(to.getTime() + 86400000 - 1);
  const bills: any[] = await Bill.find(excludeDeleted({ organizationId: orgId, 'payments.0': { $exists: true } })).populate('vendorId', 'name').select('billNo vendorId currency payments').lean();
  const rows: any[] = [];
  for (const b of bills) for (const p of b.payments) { const t = new Date(p.paidOn); if ((from && t < from) || (to && t > to)) continue; rows.push({ billId: String(b._id), billNo: b.billNo, vendor: b.vendorId?.name, currency: b.currency, amount: p.amount, whtDeducted: p.whtDeducted || 0, paidOn: p.paidOn, method: p.method, reference: p.reference }); }
  res.json({ success: true, data: rows.sort((a, b) => +new Date(b.paidOn) - +new Date(a.paidOn)) });
}));

/** Expense categories the bill form offers (same list that expense claims use). */
payablesRouter.get('/categories', requireModule('purchases'), (_req, res) => { res.json({ success: true, data: CATEGORIES }); });
