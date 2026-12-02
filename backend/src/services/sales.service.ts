import { Invoice, BankAccount, round2 } from '../models/Finance';
import { Client } from '../models/Client';
import { RecurringInvoice, SalesDoc } from '../models/SalesDoc';
import { excludeDeleted } from '../utils/softDeletePlugin';
import { logger } from '../utils/logger';
import { notify } from './notify.service';
import { usersWithModule } from './access.service';
import { createDraftInvoice } from '../routes/finance.routes';

/** Adds `n` weeks/months/… to a date; month-ends are kept (31 Jan + 1 month = 28/29 Feb, not 3 Mar). */
export function addInterval(from: Date, freq: string, n: number): Date {
  const d = new Date(from);
  if (freq === 'weekly') { d.setUTCDate(d.getUTCDate() + 7 * n); return d; }
  const months = freq === 'yearly' ? 12 * n : freq === 'quarterly' ? 3 * n : n;
  const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last)); return d;
}

/** Raises a draft invoice from one recurring template and moves it on to its next date. */
export async function runRecurringOnce(rec: any, now = new Date()) {
  const orgId = String(rec.organizationId);
  const runDate: Date = rec.nextRunAt || rec.startDate;
  const due = new Date(runDate.getTime() + (rec.termsDays || 30) * 86400000);
  const inv: any = await createDraftInvoice(orgId, { id: String(rec.createdById), name: 'Recurring invoice' }, {
    clientId: String(rec.clientId), bankAccountId: String(rec.bankAccountId), invoiceType: rec.invoiceType, currency: rec.currency, vatRate: rec.vatRate, whtRate: rec.whtRate,
    items: rec.items.map((i: any) => ({ description: i.description, quantity: i.quantity, unitFee: i.unitFee })), issueDate: runDate, dueDate: due, notes: rec.notes, referenceNo: `${rec.name} · run ${rec.runCount + 1}`,
  }, { recurringId: rec._id });
  if (rec.autoSubmit) { inv.status = 'pending_approval'; inv.submittedAt = new Date(); inv.history.push({ action: 'submitted', byName: 'Recurring invoice', note: 'sent for approval automatically' }); await inv.save(); }
  rec.runCount += 1; rec.lastRunAt = now; rec.lastError = undefined;
  const next = addInterval(runDate, rec.frequency, rec.interval || 1);
  if ((rec.endDate && next > rec.endDate) || (rec.maxRuns && rec.runCount >= rec.maxRuns)) { rec.status = 'completed'; rec.nextRunAt = undefined; } else rec.nextRunAt = next;
  await rec.save();
  const who = Array.from(new Set([String(rec.createdById), ...(await usersWithModule(orgId, 'invoices')).map((u: any) => String(u._id))]));
  await notify({ organizationId: orgId, userIds: who, title: `Recurring invoice raised: ${inv.invoiceNo}`, body: `${rec.name} — ${rec.autoSubmit ? 'waiting for approval' : 'saved as a draft for you to review'}.`, link: `/invoices?invoice=${inv._id}` }).catch(() => undefined);
  return inv;
}

/** Runs every active template that is due. A failure on one template is recorded on it and does not stop the others. */
export async function runDueRecurring(orgId?: string, now = new Date()) {
  const due: any[] = await RecurringInvoice.find(excludeDeleted({ ...(orgId ? { organizationId: orgId } : {}), status: 'active', nextRunAt: { $lte: now } }));
  const out = { raised: 0, failed: 0 };
  for (const rec of due) {
    try {
      // catch up on missed runs, but never more than 12 at once
      for (let i = 0; i < 12 && rec.status === 'active' && rec.nextRunAt && rec.nextRunAt <= now; i++) { await runRecurringOnce(rec, now); out.raised++; }
    } catch (e: any) { out.failed++; rec.lastError = String(e?.message || e).slice(0, 300); await rec.save().catch(() => undefined); logger.error({ err: e?.message, rec: String(rec._id) }, 'recurring invoice failed'); }
  }
  return out;
}

/** Outstanding invoices grouped into age buckets by days past due, per client, in naira. */
export async function receivablesAging(orgId: string, asOf: Date) {
  const invs: any[] = await Invoice.find(excludeDeleted({ organizationId: orgId, status: { $in: ['approved', 'sent', 'partially_paid'] }, issueDate: { $lte: asOf } })).select('invoiceNo clientId currency exchangeRate balance dueDate issueDate total').lean();
  const clients: any[] = await Client.find({ _id: { $in: Array.from(new Set(invs.map((i) => String(i.clientId)))) } }).select('name').lean();
  const name = new Map(clients.map((c) => [String(c._id), c.name]));
  const BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'] as const;
  const rows = new Map<string, any>(); const totals: Record<string, number> = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 };
  const detail: any[] = [];
  for (const i of invs) {
    const amt = round2((i.balance || 0) * (i.currency === 'NGN' ? 1 : i.exchangeRate || 1)); if (amt <= 0) continue;
    const days = Math.floor((asOf.getTime() - new Date(i.dueDate).getTime()) / 86400000);
    const b = days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90_plus';
    const k = String(i.clientId); const r = rows.get(k) || { clientId: k, client: name.get(k) || 'Unknown', current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 };
    r[b] = round2(r[b] + amt); r.total = round2(r.total + amt); rows.set(k, r); totals[b] = round2(totals[b] + amt); totals.total = round2(totals.total + amt);
    detail.push({ invoiceId: String(i._id), invoiceNo: i.invoiceNo, client: r.client, dueDate: i.dueDate, daysPastDue: Math.max(days, 0), bucket: b, balanceNgn: amt, currency: i.currency });
  }
  // credit notes still available to the client reduce what they really owe
  const cns: any[] = await SalesDoc.find(excludeDeleted({ organizationId: orgId, type: 'credit_note', status: 'open', unapplied: { $gt: 0 } })).select('clientId unapplied currency exchangeRate number').lean();
  const unappliedCredit = round2(cns.reduce((s, c) => s + c.unapplied * (c.currency === 'NGN' ? 1 : c.exchangeRate || 1), 0));
  return { asOf, buckets: BUCKETS, rows: Array.from(rows.values()).sort((a, b) => b.total - a.total), totals, detail: detail.sort((a, b) => b.daysPastDue - a.daysPastDue), unappliedCredit };
}

export async function defaultCollectionBank(orgId: string) {
  const b: any = (await BankAccount.findOne(excludeDeleted({ organizationId: orgId, status: 'active', purpose: 'collections' })).sort('createdAt')) || (await BankAccount.findOne(excludeDeleted({ organizationId: orgId, status: 'active' })).sort('createdAt'));
  return b ? String(b._id) : null;
}
