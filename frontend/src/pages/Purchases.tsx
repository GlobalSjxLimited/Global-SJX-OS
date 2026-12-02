import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, FileDown, Send } from 'lucide-react';
import { api, apiErrorMessage } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { useApi } from '@/lib/useApi';
import { PageHead, Tabs, Empty, Loading, ErrorNote } from '@/components/ui/PageHead';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { EntitySelect } from '@/components/ui/EntitySelect';
import { money, fdate, label, toInputDate, saveBlob, filenameFrom } from '@/lib/format';

type DocType = 'purchase_order' | 'vendor_credit';
const num = { textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' as const };
const TONE: Record<string, 'success' | 'gold' | 'danger' | 'neutral' | 'accent'> = {
  draft: 'neutral', pending_approval: 'gold', approved: 'accent', sent: 'accent', received: 'accent', billed: 'success', open: 'gold', closed: 'success',
  partially_paid: 'gold', paid: 'success', void: 'danger',
};
const idOf = (v: any) => (v && typeof v === 'object' ? String(v._id) : String(v || ''));
type Line = { description: string; category: string; quantity: number; unitPrice: number };
const blankLine = (): Line => ({ description: '', category: 'Other', quantity: 1, unitPrice: 0 });

export function Purchases() {
  const [tab, setTab] = useState<'bill' | DocType>('bill');
  return (
    <div className="page-enter">
      <PageHead title="Purchases" subtitle="Supplier bills, purchase orders and vendor credits. Approved bills and credits post to the books; payments clear what you owe." />
      <Tabs tabs={[{ key: 'bill', label: 'Bills' }, { key: 'purchase_order', label: 'Purchase orders' }, { key: 'vendor_credit', label: 'Vendor credits' }]} value={tab} onChange={(k) => setTab(k as any)} />
      <div style={{ marginTop: 16 }}>{tab === 'bill' ? <BillList /> : <DocList key={tab} type={tab} />}</div>
    </div>
  );
}

function LinesEditor({ lines, setLines, currency, vatRate, categories }: { lines: Line[]; setLines: (l: Line[]) => void; currency: string; vatRate: number; categories: string[] }) {
  const sub = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0), 0); const vat = Math.round(sub * vatRate) / 100;
  const set = (i: number, p: Partial<Line>) => setLines(lines.map((l, x) => (x === i ? { ...l, ...p } : l)));
  return (
    <div className="field full">
      <label>Line items</label>
      {lines.map((l, i) => (
        <div key={i} className="row-gap" style={{ marginBottom: 6, alignItems: 'center' }}>
          <input className="input grow" placeholder="Description" value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
          <select className="input" style={{ width: 170 }} aria-label="Expense category" value={l.category} onChange={(e) => set(i, { category: e.target.value })}>{categories.map((c) => <option key={c}>{c}</option>)}</select>
          <input className="input" type="number" min={0} style={{ width: 80 }} aria-label="Quantity" value={l.quantity} onChange={(e) => set(i, { quantity: Number(e.target.value) })} />
          <input className="input" type="number" min={0} style={{ width: 130 }} aria-label="Unit price" value={l.unitPrice} onChange={(e) => set(i, { unitPrice: Number(e.target.value) })} />
          <button className="icon-btn" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, x) => x !== i))}><Trash2 size={15} /></button>
        </div>))}
      <button className="btn btn-ghost btn-sm" onClick={() => setLines([...lines, blankLine()])}><Plus size={14} /> Add line</button>
      <div className="text-muted" style={{ textAlign: 'right', marginTop: 8 }}>Subtotal {money(sub, currency)} · VAT {money(vat, currency)} · <strong>Total {money(sub + vat, currency)}</strong></div>
    </div>
  );
}

function ReadLines({ d }: { d: any }) {
  return (
    <div className="field full"><table className="data-table" style={{ cursor: 'default' }}>
      <thead><tr><th>Description</th><th>Category</th><th style={num}>Qty</th><th style={num}>Unit price</th><th style={num}>Amount</th></tr></thead>
      <tbody>{(d?.items || []).map((i: any, x: number) => <tr key={x}><td>{i.description}</td><td>{i.category}</td><td style={num}>{i.quantity}</td><td style={num}>{money(i.unitPrice, d.currency)}</td><td style={num}>{money(i.amount, d.currency)}</td></tr>)}</tbody>
      <tfoot><tr><td colSpan={4} style={num}>VAT ({d?.vatRate}%)</td><td style={num}>{money(d?.vatAmount, d?.currency)}</td></tr><tr><td colSpan={4} style={num}><strong>Total</strong></td><td style={num}><strong>{money(d?.total, d?.currency)}</strong></td></tr></tfoot></table></div>
  );
}

function Pager({ extra, page, setPage }: { extra: any; page: number; setPage: (n: number) => void }) {
  return extra?.pages > 1 ? <div className="row-gap" style={{ marginTop: 12, justifyContent: 'center' }}>
    <button className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="text-muted">Page {page} of {extra.pages}</span>
    <button className="btn btn-ghost btn-sm" disabled={page >= extra.pages} onClick={() => setPage(page + 1)}>Next</button></div> : null;
}

/* ------------------------------------------------------------------ bills */
function BillList() {
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [overdue, setOverdue] = useState(false); const [page, setPage] = useState(1);
  const { data, extra, loading, error, reload } = useApi<any[]>('/bills', { status: overdue ? undefined : status || undefined, overdue: overdue || undefined, q: q || undefined, page });
  const [open, setOpen] = useState<string | 'new' | null>(null);
  return (
    <>
      <div className="filter-bar">
        <input className="input grow" placeholder="Search bill or supplier invoice number…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select className="input" value={status} disabled={overdue} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{['draft', 'pending_approval', 'approved', 'partially_paid', 'paid', 'void'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
        <label className="row-gap"><input type="checkbox" checked={overdue} onChange={(e) => { setOverdue(e.target.checked); setPage(1); }} /> Overdue only</label>
        <button className="btn btn-primary" onClick={() => setOpen('new')}><Plus size={15} /> New bill</button>
      </div>
      <ErrorNote message={error} />
      {loading && !data ? <Loading /> : !data?.length ? <Empty title="No bills yet" /> : (
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th>Bill</th><th>Supplier</th><th>Supplier ref</th><th>Due</th><th style={num}>Total</th><th style={num}>Balance</th><th>Status</th></tr></thead>
          <tbody>{data.map((b) => (
            <tr key={b._id} onClick={() => setOpen(b._id)}>
              <td><strong>{b.billNo}</strong></td><td>{b.vendorId?.name || '—'}</td><td>{b.vendorBillNo || '—'}</td>
              <td style={['approved', 'partially_paid'].includes(b.status) && new Date(b.dueDate) < new Date() ? { color: 'var(--danger)' } : undefined}>{fdate(b.dueDate)}</td>
              <td style={num}>{money(b.total, b.currency)}</td><td style={num}>{money(b.balance, b.currency)}</td><td><Badge tone={TONE[b.status] || 'neutral'}>{label(b.status)}</Badge></td>
            </tr>))}</tbody>
        </table></div>)}
      <Pager extra={extra} page={page} setPage={setPage} />
      {open && <BillModal id={open === 'new' ? null : open} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}

function BillModal({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const { showError, showSuccess } = useToast();
  const doc = useApi<any>(id ? `/bills/${id}` : null); const vendors = useApi<any[]>('/vendors', { limit: 200 }); const banks = useApi<any[]>('/bank-accounts');
  const cats = useApi<string[]>('/payables/categories'); const categories = cats.data || ['Other'];
  const d = doc.data; const isNew = !id; const editable = isNew || d?.status === 'draft';
  const [f, setF] = useState<any>({ vendorId: '', vendorBillNo: '', issueDate: toInputDate(new Date()), dueDate: '', currency: 'NGN', vatRate: 7.5, whtRate: 0, notes: '' });
  const [lines, setLines] = useState<Line[]>([blankLine()]); const [busy, setBusy] = useState(false); const [pay, setPay] = useState(false);
  useEffect(() => {
    if (!d) return;
    setF({ vendorId: idOf(d.vendorId), vendorBillNo: d.vendorBillNo || '', issueDate: toInputDate(d.issueDate), dueDate: toInputDate(d.dueDate), currency: d.currency, vatRate: d.vatRate ?? 7.5, whtRate: d.whtRate ?? 0, notes: d.notes || '' });
    setLines((d.items || []).map((i: any) => ({ description: i.description, category: i.category, quantity: i.quantity, unitPrice: i.unitPrice })));
  }, [d?._id, d?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  async function run(fn: () => Promise<any>, ok: string, close = false) {
    setBusy(true);
    try { await fn(); showSuccess(ok); onChanged(); if (close) onClose(); else doc.reload(); setPay(false); } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); }
  }
  const body = () => ({ vendorId: f.vendorId, vendorBillNo: f.vendorBillNo || undefined, issueDate: f.issueDate || undefined, dueDate: f.dueDate || undefined, currency: f.currency, vatRate: Number(f.vatRate), whtRate: Number(f.whtRate), notes: f.notes || undefined, items: lines });
  const save = () => run(async () => { if (isNew) await api.post('/bills', body()); else await api.put(`/bills/${id}`, body()); }, 'Saved.', isNew);
  const act = (path: string, payload: any, ok: string) => run(() => api.post(`/bills/${id}/${path}`, payload || {}), ok);
  const st = d?.status;
  const footer = (
    <div className="row-gap" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <button className="btn btn-ghost" onClick={onClose}>Close</button>
      {editable && <button className="btn btn-primary" disabled={busy || !f.vendorId || lines.some((l) => !l.description.trim())} onClick={save}>{isNew ? 'Create draft' : 'Save changes'}</button>}
      {st === 'draft' && <button className="btn btn-ghost" disabled={busy} onClick={() => act('submit', null, 'Submitted for approval.')}><Send size={15} /> Submit for approval</button>}
      {st === 'pending_approval' && <button className="btn btn-primary" disabled={busy} onClick={() => act('approve', null, 'Bill approved and posted to the books.')}>Approve & post</button>}
      {st === 'pending_approval' && <button className="btn btn-ghost" disabled={busy} onClick={() => { const reason = prompt('Why is it being sent back?'); if (reason) act('reject', { reason }, 'Sent back to draft.'); }}>Send back</button>}
      {['approved', 'partially_paid'].includes(st) && <button className="btn btn-primary" onClick={() => setPay(true)}>Record payment</button>}
      {st && !['void', 'paid'].includes(st) && !(d.payments || []).length && !(d.creditsApplied || []).length && st !== 'draft' && <button className="btn btn-ghost" disabled={busy} onClick={() => { const reason = prompt('Reason for voiding?'); if (reason) act('void', { reason }, 'Voided.'); }}>Void</button>}
      {st === 'draft' && <button className="btn btn-ghost" disabled={busy} onClick={() => { if (confirm('Delete this draft?')) run(() => api.delete(`/bills/${id}`), 'Deleted.', true); }}>Delete</button>}
    </div>
  );
  return (
    <Modal open onClose={onClose} size="wide" title={isNew ? 'New bill' : `${d?.billNo || 'Bill'} · ${label(st)}`} footer={footer}>
      {!isNew && doc.loading && !d ? <Loading /> : (<>
        <ErrorNote message={doc.error} />
        <div className="form-grid">
          <div className="field"><label>Supplier</label><EntitySelect kind="vendor" disabled={!editable} value={f.vendorId} emptyLabel="Choose a vendor…" onChange={(id) => setF({ ...f, vendorId: id })} /></div>
          <div className="field"><label>Supplier's invoice number</label><input className="input" disabled={!editable} value={f.vendorBillNo} onChange={(e) => setF({ ...f, vendorBillNo: e.target.value })} /></div>
          <div className="field"><label>Bill date</label><input className="input" type="date" disabled={!editable} value={f.issueDate} onChange={(e) => setF({ ...f, issueDate: e.target.value })} /></div>
          <div className="field"><label>Due date (blank = 30 days)</label><input className="input" type="date" disabled={!editable} value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></div>
          <div className="field"><label>Currency</label><select className="input" disabled={!isNew} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{['NGN', 'USD', 'GBP', 'EUR'].map((c) => <option key={c}>{c}</option>)}</select></div>
          <div className="field"><label>VAT %</label><input className="input" type="number" min={0} max={100} step="0.5" disabled={!editable} value={f.vatRate} onChange={(e) => setF({ ...f, vatRate: e.target.value })} /></div>
          <div className="field"><label>Withholding tax % (deducted when we pay)</label><input className="input" type="number" min={0} max={100} step="0.5" disabled={!editable} value={f.whtRate} onChange={(e) => setF({ ...f, whtRate: e.target.value })} /></div>
          {editable ? <LinesEditor lines={lines} setLines={setLines} currency={f.currency} vatRate={Number(f.vatRate) || 0} categories={categories} /> : <ReadLines d={d} />}
          <div className="field full"><label>Notes</label><textarea className="input" rows={2} disabled={!editable} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
        </div>
        {!isNew && d && !editable && <div className="text-muted" style={{ marginTop: 10 }}>Paid {money(d.amountPaid, d.currency)} · Credits {money(d.creditTotal, d.currency)} · <strong>Balance {money(d.balance, d.currency)}</strong>{d.whtAmount > 0 && ` · WHT to withhold ${money(d.whtAmount, d.currency)}`}</div>}
        {(d?.payments || []).length > 0 && <table className="data-table" style={{ cursor: 'default', marginTop: 10 }}><thead><tr><th>Paid on</th><th>Method</th><th>Reference</th><th style={num}>WHT</th><th style={num}>Settled</th></tr></thead><tbody>{d.payments.map((p: any, i: number) => <tr key={i}><td>{fdate(p.paidOn)}</td><td>{label(p.method)}</td><td>{p.reference || '—'}</td><td style={num}>{p.whtDeducted ? money(p.whtDeducted, d.currency) : ''}</td><td style={num}>{money(p.amount, d.currency)}</td></tr>)}</tbody></table>}
        {(d?.creditsApplied || []).length > 0 && <div className="text-muted" style={{ marginTop: 6 }}>Credits applied: {d.creditsApplied.map((c: any) => `${c.creditNo} (${money(c.amount, d.currency)})`).join(', ')}</div>}
        {pay && d && <PayPanel d={d} banks={(banks.data || []).filter((b) => b.status === 'active')} busy={busy} onGo={(p) => act('payments', p, 'Payment recorded.')} />}
      </>)}
    </Modal>
  );
}

function PayPanel({ d, banks, busy, onGo }: { d: any; banks: any[]; busy: boolean; onGo: (p: any) => void }) {
  const [amt, setAmt] = useState(String(d.balance)); const [wht, setWht] = useState<string>(''); const [bank, setBank] = useState(''); const [method, setMethod] = useState('bank_transfer'); const [ref, setRef] = useState(''); const [paidOn, setPaidOn] = useState(toInputDate(new Date()));
  const suggested = d.total > 0 ? Math.round(((Number(amt) || 0) / d.total) * d.whtAmount * 100) / 100 : 0;
  return (<div className="card" style={{ marginTop: 14, padding: 14 }}><strong>Record a payment to the supplier</strong>
    <div className="row-gap" style={{ marginTop: 8, flexWrap: 'wrap' }}>
      <input className="input" type="number" min={0} max={d.balance} style={{ width: 150 }} aria-label="Amount settled" value={amt} onChange={(e) => setAmt(e.target.value)} />
      <input className="input" type="number" min={0} style={{ width: 150 }} aria-label="WHT withheld" placeholder={`WHT ${suggested}`} value={wht} onChange={(e) => setWht(e.target.value)} />
      <input className="input" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
      <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="cheque">Cheque</option><option value="other">Other</option></select>
      <select className="input grow" value={bank} onChange={(e) => setBank(e.target.value)}><option value="">Paid from…</option>{banks.map((b) => <option key={b._id} value={b._id}>{b.bankName} · {b.accountName}</option>)}</select>
      <input className="input" placeholder="Reference" value={ref} onChange={(e) => setRef(e.target.value)} />
      <button className="btn btn-primary" disabled={busy || !(Number(amt) > 0)} onClick={() => onGo({ amount: Number(amt), whtDeducted: wht === '' ? undefined : Number(wht), paidOn, method, bankAccountId: bank || undefined, reference: ref || undefined })}>Record payment</button></div>
    <div className="text-muted" style={{ marginTop: 6 }}>Amount settled includes any WHT withheld; cash out is the amount less WHT. Leave WHT blank to withhold {suggested ? money(suggested, d.currency) : 'nothing'} in proportion.</div></div>);
}

/* --------------------------------------------- purchase orders & credits */
function DocList({ type }: { type: DocType }) {
  const T = type === 'purchase_order' ? 'purchase order' : 'vendor credit';
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [page, setPage] = useState(1);
  const { data, extra, loading, error, reload } = useApi<any[]>('/purchase-docs', { type, status: status || undefined, q: q || undefined, page });
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const statuses = type === 'purchase_order' ? ['draft', 'approved', 'sent', 'received', 'billed', 'void'] : ['draft', 'open', 'closed', 'void'];
  return (
    <>
      <div className="filter-bar">
        <input className="input grow" placeholder={`Search ${T}s…`} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{statuses.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
        <button className="btn btn-primary" onClick={() => setOpen('new')}><Plus size={15} /> New {T}</button>
      </div>
      <ErrorNote message={error} />
      {loading && !data ? <Loading /> : !data?.length ? <Empty title={`No ${T}s yet`} /> : (
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th>Number</th><th>Supplier</th><th>Date</th><th style={num}>Total</th>{type === 'vendor_credit' && <th style={num}>Unused</th>}<th>Status</th></tr></thead>
          <tbody>{data.map((d) => <tr key={d._id} onClick={() => setOpen(d._id)}><td><strong>{d.number}</strong></td><td>{d.vendorId?.name || '—'}</td><td>{fdate(d.issueDate)}</td><td style={num}>{money(d.total, d.currency)}</td>{type === 'vendor_credit' && <td style={num}>{money(d.unapplied, d.currency)}</td>}<td><Badge tone={TONE[d.status] || 'neutral'}>{label(d.status)}</Badge></td></tr>)}</tbody>
        </table></div>)}
      <Pager extra={extra} page={page} setPage={setPage} />
      {open && <DocModal type={type} id={open === 'new' ? null : open} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}

function DocModal({ type, id, onClose, onChanged }: { type: DocType; id: string | null; onClose: () => void; onChanged: () => void }) {
  const { showError, showSuccess } = useToast();
  const doc = useApi<any>(id ? `/purchase-docs/${id}` : null); const vendors = useApi<any[]>('/vendors', { limit: 200 }); const banks = useApi<any[]>('/bank-accounts');
  const cats = useApi<string[]>('/payables/categories'); const categories = cats.data || ['Other'];
  const d = doc.data; const isNew = !id; const editable = isNew || d?.status === 'draft'; const isPO = type === 'purchase_order';
  const [f, setF] = useState<any>({ vendorId: '', referenceNo: '', issueDate: toInputDate(new Date()), expectedDate: '', currency: 'NGN', vatRate: 7.5, notes: '', reason: '', againstBillId: '' });
  const [lines, setLines] = useState<Line[]>([blankLine()]); const [busy, setBusy] = useState(false); const [panel, setPanel] = useState<'' | 'apply' | 'refund'>('');
  useEffect(() => {
    if (!d) return;
    setF({ vendorId: idOf(d.vendorId), referenceNo: d.referenceNo || '', issueDate: toInputDate(d.issueDate), expectedDate: toInputDate(d.expectedDate), currency: d.currency, vatRate: d.vatRate ?? 7.5, notes: d.notes || '', reason: d.reason || '', againstBillId: idOf(d.againstBillId) });
    setLines((d.items || []).map((i: any) => ({ description: i.description, category: i.category, quantity: i.quantity, unitPrice: i.unitPrice })));
  }, [d?._id, d?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const vendorBills = useApi<any[]>(f.vendorId ? '/bills' : null, { vendorId: f.vendorId, limit: 100 });
  const openBills = useMemo(() => (vendorBills.data || []).filter((b) => idOf(b.vendorId) === f.vendorId && ['approved', 'partially_paid'].includes(b.status) && b.balance > 0), [vendorBills.data, f.vendorId]);
  async function run(fn: () => Promise<any>, ok: string, close = false) {
    setBusy(true);
    try { await fn(); showSuccess(ok); onChanged(); if (close) onClose(); else doc.reload(); setPanel(''); } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); }
  }
  const body = () => ({ type, vendorId: f.vendorId, referenceNo: f.referenceNo || undefined, issueDate: f.issueDate || undefined, expectedDate: f.expectedDate || null, currency: f.currency, vatRate: Number(f.vatRate), notes: f.notes || undefined, items: lines, ...(isPO ? {} : { reason: f.reason || undefined, againstBillId: f.againstBillId || undefined }) });
  const save = () => run(async () => { if (isNew) await api.post('/purchase-docs', body()); else await api.put(`/purchase-docs/${id}`, body()); }, 'Saved.', isNew);
  const act = (path: string, payload: any, ok: string) => run(() => api.post(`/purchase-docs/${id}/${path}`, payload || {}), ok);
  async function pdf() { try { const r = await api.get(`/purchase-docs/${id}/pdf`, { responseType: 'blob' }); saveBlob(r.data, filenameFrom(r.headers['content-disposition'], `${d.number}.pdf`)); } catch (e) { showError(apiErrorMessage(e)); } }
  const st = d?.status;
  const footer = (
    <div className="row-gap" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <button className="btn btn-ghost" onClick={onClose}>Close</button>
      {!isNew && <button className="btn btn-ghost" onClick={pdf}><FileDown size={15} /> PDF</button>}
      {editable && <button className="btn btn-primary" disabled={busy || !f.vendorId || lines.some((l) => !l.description.trim())} onClick={save}>{isNew ? 'Create draft' : 'Save changes'}</button>}
      {isPO && st === 'draft' && <button className="btn btn-primary" disabled={busy} onClick={() => act('approve', null, 'Purchase order approved.')}>Approve</button>}
      {isPO && ['approved', 'sent'].includes(st) && <button className="btn btn-ghost" disabled={busy} onClick={() => act('send', {}, 'Purchase order emailed to the supplier.')}><Send size={15} /> {st === 'sent' ? 'Resend' : 'Send to supplier'}</button>}
      {isPO && ['approved', 'sent'].includes(st) && <button className="btn btn-ghost" disabled={busy} onClick={() => act('receive', null, 'Marked received.')}>Mark received</button>}
      {isPO && ['approved', 'sent', 'received'].includes(st) && <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.post(`/purchase-docs/${id}/convert`, {}), 'Draft bill created. Find it under Bills.')}>Convert to bill</button>}
      {!isPO && st === 'draft' && <button className="btn btn-primary" disabled={busy} onClick={() => act('open', null, 'Vendor credit approved and posted to the books.')}>Approve & post</button>}
      {!isPO && st === 'open' && d.unapplied > 0 && <button className="btn btn-primary" onClick={() => setPanel('apply')}>Apply to bill</button>}
      {!isPO && st === 'open' && d.unapplied > 0 && <button className="btn btn-ghost" onClick={() => setPanel('refund')}>Record refund</button>}
      {!isNew && st && !['void', 'billed', 'closed', 'draft'].includes(st) && <button className="btn btn-ghost" disabled={busy} onClick={() => { const reason = prompt('Reason for voiding?'); if (reason) act('void', { reason }, 'Voided.'); }}>Void</button>}
      {!isNew && st === 'draft' && <button className="btn btn-ghost" disabled={busy} onClick={() => { if (confirm('Delete this draft?')) run(() => api.delete(`/purchase-docs/${id}`), 'Deleted.', true); }}>Delete</button>}
    </div>
  );
  return (
    <Modal open onClose={onClose} size="wide" title={isNew ? `New ${isPO ? 'purchase order' : 'vendor credit'}` : `${d?.number || ''} · ${label(st)}`} footer={footer}>
      {!isNew && doc.loading && !d ? <Loading /> : (<>
        <ErrorNote message={doc.error} />
        <div className="form-grid">
          <div className="field"><label>Supplier</label><EntitySelect kind="vendor" disabled={!editable} value={f.vendorId} emptyLabel="Choose a vendor…" onChange={(id) => setF({ ...f, vendorId: id, againstBillId: '' })} /></div>
          <div className="field"><label>{isPO ? 'Reference' : 'Reason'}</label><input className="input" disabled={!editable} value={isPO ? f.referenceNo : f.reason} onChange={(e) => setF({ ...f, [isPO ? 'referenceNo' : 'reason']: e.target.value })} /></div>
          <div className="field"><label>Date</label><input className="input" type="date" disabled={!editable} value={f.issueDate} onChange={(e) => setF({ ...f, issueDate: e.target.value })} /></div>
          {isPO && <div className="field"><label>Expected delivery</label><input className="input" type="date" disabled={!editable} value={f.expectedDate} onChange={(e) => setF({ ...f, expectedDate: e.target.value })} /></div>}
          {!isPO && <div className="field"><label>Against bill (optional)</label><select className="input" disabled={!editable} value={f.againstBillId} onChange={(e) => setF({ ...f, againstBillId: e.target.value })}><option value="">None</option>{(vendorBills.data || []).filter((b) => idOf(b.vendorId) === f.vendorId).map((b) => <option key={b._id} value={b._id}>{b.billNo} · {money(b.total, b.currency)}</option>)}</select></div>}
          <div className="field"><label>Currency</label><select className="input" disabled={!isNew} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{['NGN', 'USD', 'GBP', 'EUR'].map((c) => <option key={c}>{c}</option>)}</select></div>
          <div className="field"><label>VAT %</label><input className="input" type="number" min={0} max={100} step="0.5" disabled={!editable} value={f.vatRate} onChange={(e) => setF({ ...f, vatRate: e.target.value })} /></div>
          {editable ? <LinesEditor lines={lines} setLines={setLines} currency={f.currency} vatRate={Number(f.vatRate) || 0} categories={categories} /> : <ReadLines d={d} />}
          <div className="field full"><label>Notes</label><textarea className="input" rows={2} disabled={!editable} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
        </div>
        {!isPO && !isNew && d && <div className="text-muted" style={{ marginTop: 10 }}>Applied {money(d.applied, d.currency)} · Refunded {money(d.refunded, d.currency)} · <strong>Unused {money(d.unapplied, d.currency)}</strong>{(d.applications || []).length > 0 && <div>Applied to: {d.applications.map((a: any) => `${a.billNo} (${money(a.amount, d.currency)})`).join(', ')}</div>}</div>}
        {isPO && d?.billNo && <div className="text-muted" style={{ marginTop: 10 }}>Bill raised: <strong>{d.billNo}</strong></div>}
        {panel === 'apply' && <ApplyPanel d={d} bills={openBills} busy={busy} onGo={(billId, amount) => act('apply', { billId, amount }, 'Credit applied.')} />}
        {panel === 'refund' && <RefundPanel d={d} banks={(banks.data || []).filter((b) => b.status === 'active')} busy={busy} onGo={(p) => act('refund', p, 'Refund recorded.')} />}
      </>)}
    </Modal>
  );
}

function ApplyPanel({ d, bills, busy, onGo }: { d: any; bills: any[]; busy: boolean; onGo: (billId: string, amount: number) => void }) {
  const [bill, setBill] = useState(''); const [amt, setAmt] = useState('');
  return (<div className="card" style={{ marginTop: 14, padding: 14 }}><strong>Apply to a bill</strong>
    <div className="row-gap" style={{ marginTop: 8, flexWrap: 'wrap' }}>
      <select className="input grow" value={bill} onChange={(e) => { setBill(e.target.value); const s = bills.find((b) => b._id === e.target.value); setAmt(s ? String(Math.min(s.balance, d.unapplied)) : ''); }}><option value="">Choose an open bill…</option>{bills.map((b) => <option key={b._id} value={b._id}>{b.billNo} · owes {money(b.balance, b.currency)}</option>)}</select>
      <input className="input" type="number" min={0} style={{ width: 150 }} value={amt} onChange={(e) => setAmt(e.target.value)} />
      <button className="btn btn-primary" disabled={busy || !bill || !(Number(amt) > 0)} onClick={() => onGo(bill, Number(amt))}>Apply</button></div>
    {!bills.length && <div className="text-muted" style={{ marginTop: 6 }}>This supplier has no approved bill with a balance.</div>}</div>);
}
function RefundPanel({ d, banks, busy, onGo }: { d: any; banks: any[]; busy: boolean; onGo: (p: any) => void }) {
  const [bank, setBank] = useState(''); const [amt, setAmt] = useState(String(d.unapplied)); const [method, setMethod] = useState('bank_transfer'); const [ref, setRef] = useState('');
  return (<div className="card" style={{ marginTop: 14, padding: 14 }}><strong>Refund received from the supplier</strong>
    <div className="row-gap" style={{ marginTop: 8, flexWrap: 'wrap' }}>
      <select className="input grow" value={bank} onChange={(e) => setBank(e.target.value)}><option value="">Received into…</option>{banks.map((b) => <option key={b._id} value={b._id}>{b.bankName} · {b.accountName}</option>)}</select>
      <input className="input" type="number" min={0} max={d.unapplied} style={{ width: 140 }} value={amt} onChange={(e) => setAmt(e.target.value)} />
      <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="cheque">Cheque</option></select>
      <input className="input" placeholder="Reference" value={ref} onChange={(e) => setRef(e.target.value)} />
      <button className="btn btn-primary" disabled={busy || !bank || !(Number(amt) > 0)} onClick={() => onGo({ amount: Number(amt), bankAccountId: bank, method, reference: ref || undefined })}>Record refund</button></div></div>);
}
