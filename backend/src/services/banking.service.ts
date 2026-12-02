import { ApiError } from '../utils/ApiError';
import { Account, Journal } from '../models/Ledger';
import { BankTransaction, BankRule } from '../models/Banking';
import { bankLedgerAccount, systemAccount, postJournal, reverseBySource } from './ledger.service';

const r2 = (n: number) => Math.round(n * 100) / 100;
const DAY = 86400000;

/** The ledger accounts a bank account's money can sit in: its own account, plus the shared default bank account that payments recorded without a bank land in. */
export async function bankLedgerIds(orgId: string, bankAccountId: string) {
  const own = await bankLedgerAccount(orgId, bankAccountId); const dflt = await systemAccount(orgId, 'bank_default');
  return { own, ids: Array.from(new Set([own, dflt])) };
}

async function usedJournalIds(orgId: string) {
  const used = await BankTransaction.find({ organizationId: orgId, isDeleted: { $ne: true }, $or: [{ matchedJournalId: { $exists: true } }, { postedJournalId: { $exists: true } }] }).select('matchedJournalId postedJournalId').lean();
  const s = new Set<string>(); for (const u of used as any[]) { if (u.matchedJournalId) s.add(String(u.matchedJournalId)); if (u.postedJournalId) s.add(String(u.postedJournalId)); } return s;
}

export interface Candidate { journalId: string; number: string; date: Date; memo?: string; reference?: string; amount: number; sourceType?: string; sourceRef?: string; dayDiff: number }

/** Ledger entries that moved this much money through the bank account around this date and are not already tied to a statement line. */
export async function candidatesFor(orgId: string, txn: any, used?: Set<string>, windowDays = 7): Promise<Candidate[]> {
  const { ids } = await bankLedgerIds(orgId, String(txn.bankAccountId)); const taken = used || (await usedJournalIds(orgId));
  const from = new Date(txn.date.getTime() - windowDays * DAY); const to = new Date(txn.date.getTime() + windowDays * DAY + DAY - 1);
  const js: any[] = await Journal.find({ organizationId: orgId, status: 'posted', date: { $gte: from, $lte: to }, 'lines.accountId': { $in: ids }, reversedById: { $exists: false }, reversalOfId: { $exists: false } }).lean();
  const out: Candidate[] = [];
  for (const j of js) {
    if (taken.has(String(j._id))) continue;
    const net = r2(j.lines.filter((l: any) => ids.includes(String(l.accountId))).reduce((s: number, l: any) => s + (l.debit || 0) - (l.credit || 0), 0));
    if (Math.abs(net - txn.amount) > 0.005) continue;
    out.push({ journalId: String(j._id), number: j.number, date: j.date, memo: j.memo, reference: j.reference, amount: net, sourceType: j.sourceType, sourceRef: j.sourceRef, dayDiff: Math.round(Math.abs(j.date.getTime() - txn.date.getTime()) / DAY) });
  }
  return out.sort((a, b) => a.dayDiff - b.dayDiff);
}

export function ruleMatches(rule: any, txn: any): boolean {
  if (!rule.active) return false;
  if (rule.bankAccountId && String(rule.bankAccountId) !== String(txn.bankAccountId)) return false;
  if (rule.direction === 'in' && txn.amount <= 0) return false; if (rule.direction === 'out' && txn.amount >= 0) return false;
  const abs = Math.abs(txn.amount); if (rule.amountMin !== undefined && rule.amountMin !== null && abs < rule.amountMin) return false; if (rule.amountMax !== undefined && rule.amountMax !== null && abs > rule.amountMax) return false;
  if (rule.contains?.length) { const hay = `${txn.description || ''} ${txn.reference || ''}`.toLowerCase(); if (!rule.contains.some((w: string) => w && hay.includes(w.toLowerCase()))) return false; }
  return true;
}

export async function matchTxn(txn: any, journalId: string, by: 'auto' | 'manual') {
  const j: any = await Journal.findOne({ _id: journalId, organizationId: txn.organizationId, status: 'posted' }); if (!j) throw ApiError.notFound('Journal not found');
  txn.status = 'matched'; txn.matchedJournalId = j._id; txn.matchedJournalNo = j.number; txn.matchedBy = by; txn.suggestedAccountId = undefined; txn.suggestedRuleId = undefined; txn.suggestedRuleName = undefined; await txn.save(); return txn;
}

/** Books a statement line that has no ledger entry yet (a bank charge, interest, a sale paid straight in…): one journal between the bank and the chosen account. */
export async function categorizeTxn(txn: any, accountId: string, memo: string | undefined, userId: string | undefined, by: 'manual' | 'rule') {
  const orgId = String(txn.organizationId); const acc: any = await Account.findOne({ _id: accountId, organizationId: orgId });
  if (!acc || !acc.isActive) throw ApiError.badRequest('Choose an active ledger account.');
  const { own } = await bankLedgerIds(orgId, String(txn.bankAccountId)); if (String(acc._id) === own) throw ApiError.badRequest('Pick the other side of the entry, not the bank account itself.');
  const amt = Math.abs(txn.amount); const text = (memo || txn.description || 'Bank transaction').slice(0, 280);
  const lines = txn.amount > 0 ? [{ accountId: own, debit: amt, description: text }, { accountId: String(acc._id), credit: amt, description: text }] : [{ accountId: String(acc._id), debit: amt, description: text }, { accountId: own, credit: amt, description: text }];
  const j: any = await postJournal({ organizationId: orgId, date: txn.date, memo: `Bank: ${text}`, reference: txn.reference, lines, createdById: userId, sourceType: 'bank_transaction', sourceId: txn._id, sourceRef: txn.reference || undefined, sourceKey: `banktxn:${txn._id}` });
  txn.status = 'categorized'; txn.postedJournalId = j._id; txn.postedJournalNo = j.number; txn.categoryAccountId = acc._id; txn.categoryName = `${acc.code} ${acc.name}`; txn.matchedBy = by; txn.suggestedAccountId = undefined; txn.suggestedRuleId = undefined; txn.suggestedRuleName = undefined;
  await txn.save(); return txn;
}

/** Undo a match or a categorisation. A categorised line has its journal reversed, so the books stay honest. */
export async function unmatchTxn(txn: any, userId?: string) {
  if (txn.reconciliationId) throw ApiError.conflict('This line is reconciled. Undo that reconciliation first.');
  if (txn.status === 'categorized') await reverseBySource(String(txn.organizationId), `banktxn:${txn._id}`, userId);
  txn.status = 'unmatched'; for (const k of ['matchedJournalId', 'matchedJournalNo', 'postedJournalId', 'postedJournalNo', 'categoryAccountId', 'categoryName', 'matchedBy']) txn.set(k, undefined); await txn.save(); return txn;
}

/** Runs matching, then rules, over unmatched lines. Returns how many were matched, suggested a rule, or booked by an auto-post rule. */
export async function processTransactions(orgId: string, txns: any[], userId?: string) {
  const used = await usedJournalIds(orgId); const rules: any[] = (await BankRule.find({ organizationId: orgId, active: true, isDeleted: { $ne: true } }).lean()).sort((a: any, b: any) => a.priority - b.priority);
  const out = { matched: 0, suggested: 0, posted: 0, failed: 0 };
  for (const t of txns) {
    if (t.status !== 'unmatched') continue;
    try {
      const cands = (await candidatesFor(orgId, t, used, 3));
      if (cands.length === 1) { await matchTxn(t, cands[0].journalId, 'auto'); used.add(cands[0].journalId); out.matched++; continue; }
      const rule = rules.find((r) => ruleMatches(r, t)); if (!rule) continue;
      await BankRule.updateOne({ _id: rule._id }, { $inc: { timesApplied: 1 } });
      if (rule.autoPost) { const before = t.postedJournalId; await categorizeTxn(t, String(rule.accountId), rule.memo, userId, 'rule'); if (!before) out.posted++; if (t.postedJournalId) used.add(String(t.postedJournalId)); }
      else { t.suggestedAccountId = rule.accountId; t.suggestedRuleId = rule._id; t.suggestedRuleName = rule.name; await t.save(); out.suggested++; }
    } catch { out.failed++; }
  }
  return out;
}
