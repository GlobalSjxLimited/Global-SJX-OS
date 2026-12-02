import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, FileDown, Send, Play, Pause, Repeat } from 'lucide-react';
import { api, apiErrorMessage } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { useApi } from '@/lib/useApi';
import { PageHead, Tabs, Empty, Loading, ErrorNote } from '@/components/ui/PageHead';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { EntitySelect } from '@/components/ui/EntitySelect';
import { money, fdate, label, toInputDate, saveBlob, filenameFrom } from '@/lib/format';

type DocType = 'estimate' | 'sales_order' | 'credit_note';
const TITLES: Record<DocType, string> = { estimate: 'Estimate', sales_order: 'Sales order', credit_note: 'Credit note' };
const num = { textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' as const };
const TONE: Record<string, 'success' | 'gold' | 'danger' | 'neutral' | 'accent'> = {
  draft: 'neutral', sent: 'accent', accepted: 'success', declined: 'danger', expired: 'danger', invoiced: 'success', open: 'gold', closed: 'success', void: 'danger',
};
const idOf = (v: any) => (v && typeof v === 'object' ? String(v._id) : String(v || ''));

export function SalesDocuments() {
  const [tab, setTab] = useState<DocType | 'recurring'>('estimate');
  return (
    <div className="page-enter">
      <PageHead title="Sales documents" subtitle="Estimates, sales orders, credit notes and recurring invoices. Credit notes post to the books when approved; the rest raise ordinary invoices." />
      <Tabs
        tabs={[{ key: 'estimate', label: 'Estimates' }, { key: 'sales_order', label: 'Sales orders' }, { key: 'credit_note', label: 'Credit notes' }, { key: 'recurring', label: 'Recurring invoices' }]}
        value={tab} onChange={(k) => setTab(k as any)}
      />
      <div style={{ marginTop: 16 }}>{tab === 'recurring' ? <Recurring /> : <DocList key={tab} type={tab} />}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ list */
function DocList({ type }: { type: DocType }) {
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [page, setPage] = useState(1);
  const { data, extra, loading, error, reload } = useApi<any[]>('/sales-docs', { type, status: status || undefined, q: q || undefined, page });
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const statuses = type === 'estimate' ? ['draft', 'sent', 'accepted', 'declined', 'expired', 'invoiced', 'void'] : type === 'sales_order' ? ['draft', 'open', 'invoiced', 'void'] : ['draft', 'open', 'closed', 'void'];
  return (
    <>
      <div className="filter-bar">
        <input className="input grow" placeholder={`Search ${TITLES[type].toLowerCase()}s…`} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{statuses.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
        <button className="btn btn-primary" onClick={() => setOpen('new')}><Plus size={15} /> New {TITLES[type].toLowerCase()}</button>
      </div>
      <ErrorNote message={error} />
      {loading && !data ? <Loading /> : !data?.length ? <Empty title={`No ${TITLES[type].toLowerCase()}s yet`} /> : (
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th>Number</th><th>Client</th><th>Subject</th><th>Date</th><th style={num}>Total</th>{type === 'credit_note' && <th style={num}>Unused</th>}<th>Status</th></tr></thead>
          <tbody>{data.map((d) => (
            <tr key={d._id} onClick={() => setOpen(d._id)}>
              <td><strong>{d.number}</strong></td><td>{d.clientId?.name || '—'}</td><td>{d.subject || d.reason || '—'}</td><td>{fdate(d.issueDate)}</td>
              <td style={num}>{money(d.total, d.currency)}</td>{type === 'credit_note' && <td style={num}>{money(d.unapplied, d.currency)}</td>}
              <td><Badge tone={TONE[d.status] || 'neutral'}>{label(d.status)}</Badge></td>
            </tr>))}</tbody>
        </table></div>
      )}
      {extra?.pages > 1 && <div className="row-gap" style={{ marginTop: 12, justifyContent: 'center' }}>
        <button className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="text-muted">Page {page} of {extra.pages}</span>
        <button className="btn btn-ghost btn-sm" disabled={page >= extra.pages} onClick={() => setPage(page + 1)}>Next</button></div>}
      {open && <DocModal type={type} id={open === 'new' ? null : open} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}

/* ------------------------------------------------------------ line items */
type Line = { description: string; quantity: number; unitFee: number };
function LinesEditor({ lines, setLines, currency, vatRate }: { lines: Line[]; setLines: (l: Line[]) => void; currency: string; vatRate: number }) {
  const sub = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitFee) || 0), 0); const vat = Math.round(sub * vatRate) / 100;
  const set = (i: number, p: Partial<Line>) => setLines(lines.map((l, x) => (x === i ? { ...l, ...p } : l)));
  return (
    <div className="field full">
      <label>Line items</label>
      {lines.map((l, i) => (
        <div key={i} className="row-gap" style={{ marginBottom: 6, alignItems: 'center' }}>
          <input className="input grow" placeholder="Description" value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
          <input className="input" type="number" min={0} style={{ width: 80 }} aria-label="Quantity" value={l.quantity} onChange={(e) => set(i, { quantity: Number(e.target.value) })} />
          <input className="input" type="number" min={0} style={{ width: 130 }} aria-label="Unit fee" value={l.unitFee} onChange={(e) => set(i, { unitFee: Number(e.target.value) })} />
          <button className="icon-btn" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, x) => x !== i))}><Trash2 size={15} /></button>
        </div>))}
      <button className="btn btn-ghost btn-sm" onClick={() => setLines([...lines, { description: '', quantity: 1, unitFee: 0 }])}><Plus size={14} /> Add line</button>
      <div className="text-muted" style={{ textAlign: 'right', marginTop: 8 }}>Subtotal {money(sub, currency)} · VAT {money(vat, currency)} · <strong>Total {money(sub + vat, currency)}</strong></div>
    </div>
  );
}

/* ----------------------------------------------------------------- modal */
function DocModal({ type, id, onClose, onChanged }: { type: DocType; id: string | null; onClose: () => void; onChanged: () => void }) {
  const { showError, showSuccess } = useToast();
  const doc = useApi<any>(id ? `/sales-docs/${id}` : null);
  const clients = useApi<any[]>('/clients', { limit: 200 });
  const banks = useApi<any[]>('/bank-accounts');
  const d = doc.data; const isNew = !id; const editable = isNew || d?.status === 'draft';
  const [f, setF] = useState<any>({ clientId: '', subject: '', issueDate: toInputDate(new Date()), expiryDate: '', currency: 'NGN', vatRate: 7.5, notes: '', terms: '', reason: '', againstInvoiceId: '' });
  const [lines, setLines] = useState<Line[]>([{ description: '', quantity: 1, unitFee: 0 }]);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<'' | 'apply' | 'refund' | 'invoice'>('');
  useEffect(() => {
    if (!d) return;
    setF({ clientId: idOf(d.clientId), subject: d.subject || '', issueDate: toInputDate(d.issueDate), expiryDate: toInputDate(d.expiryDate), currency: d.currency, vatRate: d.vatRate ?? 7.5, notes: d.notes || '', terms: d.terms || '', reason: d.reason || '', againstInvoiceId: idOf(d.againstInvoiceId) });
    setLines((d.items || []).map((i: any) => ({ description: i.description, quantity: i.quantity, unitFee: i.unitFee })));
  }, [d?._id, d?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const clientInvoices = useApi<any[]>(f.clientId ? '/invoices' : null, { clientId: f.clientId, limit: 100 });
  const openInvoices = useMemo(() => (clientInvoices.data || []).filter((i) => idOf(i.clientId) === f.clientId && ['approved', 'sent', 'partially_paid'].includes(i.status) && i.balance > 0), [clientInvoices.data, f.clientId]);

  async function run(fn: () => Promise<any>, ok: string, close = false) {
    setBusy(true);
    try { await fn(); showSuccess(ok); onChanged(); if (close) onClose(); else doc.reload(); setPanel(''); } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); }
  }
  const body = () => ({ type, clientId: f.clientId, subject: f.subject || undefined, issueDate: f.issueDate || undefined, expiryDate: f.expiryDate || null, currency: f.currency, vatRate: Number(f.vatRate), notes: f.notes || undefined, terms: f.terms || undefined, items: lines, ...(type === 'credit_note' ? { reason: f.reason || undefined, againstInvoiceId: f.againstInvoiceId || undefined } : {}) });
  const save = () => run(async () => { if (isNew) await api.post('/sales-docs', body()); else await api.put(`/sales-docs/${id}`, body()); }, 'Saved.', isNew);
  const act = (path: string, payload: any, ok: string) => run(() => api.post(`/sales-docs/${id}/${path}`, payload || {}), ok);
  async function pdf() { try { const r = await api.get(`/sales-docs/${id}/pdf`, { responseType: 'blob' }); saveBlob(r.data, filenameFrom(r.headers['content-disposition'], `${d.number}.pdf`)); } catch (e) { showError(apiErrorMessage(e)); } }

  const st = d?.status;
  const footer = (
    <div className="row-gap" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <button className="btn btn-ghost" onClick={onClose}>Close</button>
      {!isNew && <button className="btn btn-ghost" onClick={pdf}><FileDown size={15} /> PDF</button>}
      {editable && <button className="btn btn-primary" disabled={busy || !f.clientId || lines.some((l) => !l.description.trim())} onClick={save}>{isNew ? 'Create draft' : 'Save changes'}</button>}
      {!isNew && type === 'estimate' && (st === 'draft' || st === 'sent') && <button className="btn btn-ghost" disabled={busy} onClick={() => act('send', {}, 'Estimate emailed to the client.')}><Send size={15} /> {st === 'draft' ? 'Send' : 'Resend'}</button>}
      {!isNew && type === 'estimate' && (st === 'draft' || st === 'sent') && <button className="btn btn-ghost" disabled={busy} onClick={() => act('accept', {}, 'Marked accepted.')}>Mark accepted</button>}
      {!isNew && type === 'estimate' && (st === 'draft' || st === 'sent') && <button className="btn btn-ghost" disabled={busy} onClick={() => { const reason = prompt('Why was it declined? (optional)') ?? ''; act('decline', { reason }, 'Marked declined.'); }}>Mark declined</button>}
      {!isNew && type === 'estimate' && st === 'accepted' && <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.post(`/sales-docs/${id}/convert`, { to: 'sales_order' }), 'Sales order created.')}>Convert to sales order</button>}
      {!isNew && type === 'sales_order' && st === 'draft' && <button className="btn btn-ghost" disabled={busy} onClick={() => act('confirm', {}, 'Sales order confirmed.')}>Confirm</button>}
      {!isNew && ((type === 'estimate' && st === 'accepted') || (type === 'sales_order' && (st === 'open' || st === 'draft'))) && <button className="btn btn-primary" disabled={busy} onClick={() => setPanel('invoice')}>Convert to invoice</button>}
      {!isNew && type === 'credit_note' && st === 'draft' && <button className="btn btn-primary" disabled={busy} onClick={() => act('open', null, 'Credit note approved and posted to the books.')}>Approve & post</button>}
      {!isNew && type === 'credit_note' && st === 'open' && d.unapplied > 0 && <button className="btn btn-primary" onClick={() => setPanel('apply')}>Apply to invoice</button>}
      {!isNew && type === 'credit_note' && st === 'open' && d.unapplied > 0 && <button className="btn btn-ghost" onClick={() => setPanel('refund')}>Refund</button>}
      {!isNew && st && !['void', 'invoiced', 'closed'].includes(st) && st !== 'draft' && <button className="btn btn-ghost" disabled={busy} onClick={() => { const reason = prompt('Reason for voiding?'); if (reason) act('void', { reason }, 'Voided.'); }}>Void</button>}
      {!isNew && st === 'draft' && <button className="btn btn-ghost" disabled={busy} onClick={() => { if (confirm('Delete this draft?')) run(() => api.delete(`/sales-docs/${id}`), 'Deleted.', true); }}>Delete</button>}
    </div>
  );
  return (
    <Modal open onClose={onClose} size="wide" title={isNew ? `New ${TITLES[type].toLowerCase()}` : `${d?.number || TITLES[type]} · ${label(st)}`} footer={footer}>
      {!isNew && doc.loading && !d ? <Loading /> : (
        <>
          <ErrorNote message={doc.error} />
          <div className="form-grid">
            <div className="field"><label>Client</label><EntitySelect kind="client" disabled={!editable} value={f.clientId} emptyLabel="Choose a client…" onChange={(id) => setF({ ...f, clientId: id, againstInvoiceId: '' })} /></div>
            <div className="field"><label>{type === 'credit_note' ? 'Reason' : 'Subject'}</label><input className="input" disabled={!editable} value={type === 'credit_note' ? f.reason : f.subject} onChange={(e) => setF({ ...f, [type === 'credit_note' ? 'reason' : 'subject']: e.target.value })} /></div>
            <div className="field"><label>Date</label><input className="input" type="date" disabled={!editable} value={f.issueDate} onChange={(e) => setF({ ...f, issueDate: e.target.value })} /></div>
            {type === 'estimate' && <div className="field"><label>Valid until</label><input className="input" type="date" disabled={!editable} value={f.expiryDate} onChange={(e) => setF({ ...f, expiryDate: e.target.value })} /></div>}
            {type === 'credit_note' && <div className="field"><label>Against invoice (optional)</label><select className="input" disabled={!editable} value={f.againstInvoiceId} onChange={(e) => setF({ ...f, againstInvoiceId: e.target.value })}><option value="">None</option>{(clientInvoices.data || []).filter((i) => idOf(i.clientId) === f.clientId).map((i) => <option key={i._id} value={i._id}>{i.invoiceNo} · {money(i.total, i.currency)}</option>)}</select></div>}
            <div className="field"><label>Currency</label><select className="input" disabled={!isNew} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{['NGN', 'USD', 'GBP', 'EUR'].map((c) => <option key={c}>{c}</option>)}</select></div>
            <div className="field"><label>VAT %</label><input className="input" type="number" min={0} max={100} step="0.5" disabled={!editable} value={f.vatRate} onChange={(e) => setF({ ...f, vatRate: e.target.value })} /></div>
            {editable ? <LinesEditor lines={lines} setLines={setLines} currency={f.currency} vatRate={Number(f.vatRate) || 0} /> : (
              <div className="field full"><table className="data-table" style={{ cursor: 'default' }}>
                <thead><tr><th>Description</th><th style={num}>Qty</th><th style={num}>Unit fee</th><th style={num}>Amount</th></tr></thead>
                <tbody>{(d?.items || []).map((i: any, x: number) => <tr key={x}><td>{i.description}</td><td style={num}>{i.quantity}</td><td style={num}>{money(i.unitFee, d.currency)}</td><td style={num}>{money(i.amount ?? i.quantity * i.unitFee, d.currency)}</td></tr>)}</tbody>
                <tfoot><tr><td colSpan={3} style={num}>VAT ({d?.vatRate}%)</td><td style={num}>{money(d?.vatAmount, d?.currency)}</td></tr><tr><td colSpan={3} style={num}><strong>Total</strong></td><td style={num}><strong>{money(d?.total, d?.currency)}</strong></td></tr></tfoot></table></div>)}
            <div className="field full"><label>Notes</label><textarea className="input" rows={2} disabled={!editable} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
          </div>
          {!isNew && type === 'credit_note' && d && <div className="text-muted" style={{ marginTop: 10 }}>Applied {money(d.applied, d.currency)} · Refunded {money(d.refunded, d.currency)} · <strong>Unused {money(d.unapplied, d.currency)}</strong>
            {(d.applications || []).length > 0 && <div>Applied to: {(d.applications as any[]).map((a) => `${a.invoiceNo} (${money(a.amount, d.currency)})`).join(', ')}</div>}</div>}
          {!isNew && d?.invoiceNo && <div className="text-muted" style={{ marginTop: 10 }}>Invoice raised: <strong>{d.invoiceNo}</strong></div>}
          {panel === 'apply' && <ApplyPanel d={d} invoices={openInvoices} busy={busy} onGo={(invoiceId, amount) => act('apply', { invoiceId, amount }, 'Credit applied.')} />}
          {panel === 'refund' && <RefundPanel d={d} banks={(banks.data || []).filter((b) => b.status === 'active')} busy={busy} onGo={(p) => act('refund', p, 'Refund recorded.')} />}
          {panel === 'invoice' && <InvoicePanel banks={(banks.data || []).filter((b) => b.status === 'active')} busy={busy} onGo={(bankAccountId) => run(() => api.post(`/sales-docs/${id}/convert`, { to: 'invoice', bankAccountId }), 'Draft invoice created. Find it under Invoices.')} />}
        </>)}
    </Modal>
  );
}

function ApplyPanel({ d, invoices, busy, onGo }: { d: any; invoices: any[]; busy: boolean; onGo: (invoiceId: string, amount: number) => void }) {
  const [inv, setInv] = useState(''); const [amt, setAmt] = useState('');
  const sel = invoices.find((i) => i._id === inv); const max = sel ? Math.min(sel.balance, d.unapplied) : d.unapplied;
  return (<div className="card" style={{ marginTop: 14, padding: 14 }}><strong>Apply to an invoice</strong>
    <div className="row-gap" style={{ marginTop: 8, flexWrap: 'wrap' }}>
      <select className="input grow" value={inv} onChange={(e) => { setInv(e.target.value); const s = invoices.find((i) => i._id === e.target.value); setAmt(s ? String(Math.min(s.balance, d.unapplied)) : ''); }}><option value="">Choose an open invoice…</option>{invoices.map((i) => <option key={i._id} value={i._id}>{i.invoiceNo} · owes {money(i.balance, i.currency)}</option>)}</select>
      <input className="input" type="number" min={0} max={max} style={{ width: 150 }} value={amt} onChange={(e) => setAmt(e.target.value)} />
      <button className="btn btn-primary" disabled={busy || !inv || !(Number(amt) > 0)} onClick={() => onGo(inv, Number(amt))}>Apply</button></div>
    {!invoices.length && <div className="text-muted" style={{ marginTop: 6 }}>This client has no approved invoice with a balance.</div>}</div>);
}
function RefundPanel({ d, banks, busy, onGo }: { d: any; banks: any[]; busy: boolean; onGo: (p: any) => void }) {
  const [bank, setBank] = useState(''); const [amt, setAmt] = useState(String(d.unapplied)); const [method, setMethod] = useState('bank_transfer'); const [ref, setRef] = useState('');
  return (<div className="card" style={{ marginTop: 14, padding: 14 }}><strong>Refund the client</strong>
    <div className="row-gap" style={{ marginTop: 8, flexWrap: 'wrap' }}>
      <select className="input grow" value={bank} onChange={(e) => setBank(e.target.value)}><option value="">Pay from account…</option>{banks.map((b) => <option key={b._id} value={b._id}>{b.bankName} · {b.accountName}</option>)}</select>
      <input className="input" type="number" min={0} max={d.unapplied} style={{ width: 140 }} value={amt} onChange={(e) => setAmt(e.target.value)} />
      <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="cheque">Cheque</option></select>
      <input className="input" placeholder="Reference" value={ref} onChange={(e) => setRef(e.target.value)} />
      <button className="btn btn-primary" disabled={busy || !bank || !(Number(amt) > 0)} onClick={() => onGo({ amount: Number(amt), bankAccountId: bank, method, reference: ref || undefined })}>Record refund</button></div></div>);
}
function InvoicePanel({ banks, busy, onGo }: { banks: any[]; busy: boolean; onGo: (bankId: string) => void }) {
  const [bank, setBank] = useState(banks[0]?._id || '');
  useEffect(() => { if (!bank && banks[0]) setBank(banks[0]._id); }, [banks]); // eslint-disable-line react-hooks/exhaustive-deps
  return (<div className="card" style={{ marginTop: 14, padding: 14 }}><strong>Create a draft invoice</strong>
    <div className="row-gap" style={{ marginTop: 8 }}>
      <select className="input grow" value={bank} onChange={(e) => setBank(e.target.value)}><option value="">Bank account clients pay into…</option>{banks.map((b) => <option key={b._id} value={b._id}>{b.bankName} · {b.accountName}</option>)}</select>
      <button className="btn btn-primary" disabled={busy || !bank} onClick={() => onGo(bank)}>Create invoice</button></div></div>);
}

/* ------------------------------------------------------------- recurring */
function Recurring() {
  const { data, loading, error, reload } = useApi<any[]>('/recurring-invoices');
  const { showError, showSuccess } = useToast();
  const [open, setOpen] = useState<string | 'new' | null>(null);
  async function call(path: string, ok: string) { try { const r = await api.post(path); showSuccess(ok); reload(); return r; } catch (e) { showError(apiErrorMessage(e)); } }
  return (
    <>
      <div className="filter-bar"><span className="text-muted grow">Each schedule raises a draft invoice on its due date (a daily job runs at 06:10 Lagos time). Tick auto-submit to send it straight to approval.</span>
        <button className="btn btn-ghost" onClick={() => call('/recurring-invoices/run-due', 'Checked for due schedules.')}><Repeat size={15} /> Run due now</button>
        <button className="btn btn-primary" onClick={() => setOpen('new')}><Plus size={15} /> New schedule</button></div>
      <ErrorNote message={error} />
      {loading && !data ? <Loading /> : !data?.length ? <Empty title="No recurring invoices yet" /> : (
        <div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}>
          <thead><tr><th>Name</th><th>Client</th><th>Every</th><th>Next run</th><th>Raised</th><th>Status</th><th style={{ width: 230 }} /></tr></thead>
          <tbody>{data.map((r) => (
            <tr key={r._id}>
              <td><strong>{r.name}</strong>{r.lastError && <div className="text-muted" style={{ color: 'var(--danger)' }}>{r.lastError}</div>}</td><td>{r.clientId?.name}</td>
              <td>{r.interval > 1 ? `${r.interval} × ` : ''}{label(r.frequency)}</td><td>{r.status === 'active' ? fdate(r.nextRunAt) : '—'}</td><td>{r.runCount}{r.maxRuns ? ` / ${r.maxRuns}` : ''}</td>
              <td><Badge tone={r.status === 'active' ? 'success' : r.status === 'completed' ? 'gold' : 'neutral'}>{label(r.status)}</Badge></td>
              <td><div className="row-gap" style={{ justifyContent: 'flex-end' }}>
                <button className="btn btn-ghost btn-sm" onClick={() => setOpen(r._id)}>Open</button>
                {r.status === 'active' && <button className="btn btn-ghost btn-sm" onClick={() => call(`/recurring-invoices/${r._id}/run-now`, 'Draft invoice raised.')}><Play size={13} /> Run now</button>}
                {r.status === 'active' ? <button className="icon-btn" aria-label="Stop" onClick={() => call(`/recurring-invoices/${r._id}/stop`, 'Schedule stopped.')}><Pause size={15} /></button>
                  : r.status === 'stopped' ? <button className="btn btn-ghost btn-sm" onClick={() => call(`/recurring-invoices/${r._id}/resume`, 'Schedule resumed.')}>Resume</button> : null}
              </div></td>
            </tr>))}</tbody>
        </table></div>)}
      {open && <RecurringModal id={open === 'new' ? null : open} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); reload(); }} />}
    </>
  );
}

function RecurringModal({ id, onClose, onSaved }: { id: string | null; onClose: () => void; onSaved: () => void }) {
  const { showError, showSuccess } = useToast();
  const rec = useApi<any>(id ? `/recurring-invoices/${id}` : null);
  const clients = useApi<any[]>('/clients', { limit: 200 }); const banks = useApi<any[]>('/bank-accounts');
  const [f, setF] = useState<any>({ name: '', clientId: '', bankAccountId: '', frequency: 'monthly', interval: 1, startDate: toInputDate(new Date()), endDate: '', maxRuns: '', termsDays: 14, vatRate: 7.5, autoSubmit: false, notes: '' });
  const [lines, setLines] = useState<Line[]>([{ description: '', quantity: 1, unitFee: 0 }]); const [busy, setBusy] = useState(false);
  const r = rec.data;
  useEffect(() => {
    if (!r) return;
    setF({ name: r.name, clientId: idOf(r.clientId), bankAccountId: idOf(r.bankAccountId), frequency: r.frequency, interval: r.interval || 1, startDate: toInputDate(r.startDate), endDate: toInputDate(r.endDate), maxRuns: r.maxRuns || '', termsDays: r.termsDays ?? 14, vatRate: r.vatRate ?? 7.5, autoSubmit: !!r.autoSubmit, notes: r.notes || '' });
    setLines((r.items || []).map((i: any) => ({ description: i.description, quantity: i.quantity, unitFee: i.unitFee })));
  }, [r?._id, r?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    setBusy(true);
    try {
      const p = { name: f.name, clientId: f.clientId, bankAccountId: f.bankAccountId, frequency: f.frequency, interval: Number(f.interval) || 1, startDate: f.startDate, endDate: f.endDate || undefined, maxRuns: f.maxRuns ? Number(f.maxRuns) : undefined, termsDays: Number(f.termsDays), vatRate: Number(f.vatRate), autoSubmit: f.autoSubmit, notes: f.notes || undefined, items: lines };
      if (id) await api.put(`/recurring-invoices/${id}`, p); else await api.post('/recurring-invoices', p);
      showSuccess('Saved.'); onSaved();
    } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} size="wide" title={id ? `Schedule · ${r?.name || ''}` : 'New recurring invoice'}
      footer={<><button className="btn btn-ghost" onClick={onClose}>Close</button><button className="btn btn-primary" disabled={busy || !f.name || !f.clientId || !f.bankAccountId || lines.some((l) => !l.description.trim())} onClick={save}>Save</button></>}>
      <div className="form-grid">
        <div className="field"><label>Name</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Managed SOC retainer" /></div>
        <div className="field"><label>Client</label><EntitySelect kind="client" value={f.clientId} emptyLabel="Choose…" onChange={(id) => setF({ ...f, clientId: id })} /></div>
        <div className="field"><label>Bank account</label><select className="input" value={f.bankAccountId} onChange={(e) => setF({ ...f, bankAccountId: e.target.value })}><option value="">Choose…</option>{(banks.data || []).filter((b) => b.status === 'active').map((b) => <option key={b._id} value={b._id}>{b.bankName} · {b.accountName}</option>)}</select></div>
        <div className="field"><label>Repeats</label><div className="row-gap"><input className="input" type="number" min={1} style={{ width: 70 }} value={f.interval} onChange={(e) => setF({ ...f, interval: e.target.value })} /><select className="input grow" value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })}>{['weekly', 'monthly', 'quarterly', 'yearly'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></div></div>
        <div className="field"><label>First invoice on</label><input className="input" type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></div>
        <div className="field"><label>Stop after (date, optional)</label><input className="input" type="date" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></div>
        <div className="field"><label>Max invoices (optional)</label><input className="input" type="number" min={1} value={f.maxRuns} onChange={(e) => setF({ ...f, maxRuns: e.target.value })} /></div>
        <div className="field"><label>Payment terms (days)</label><input className="input" type="number" min={0} value={f.termsDays} onChange={(e) => setF({ ...f, termsDays: e.target.value })} /></div>
        <div className="field"><label>VAT %</label><input className="input" type="number" min={0} max={100} step="0.5" value={f.vatRate} onChange={(e) => setF({ ...f, vatRate: e.target.value })} /></div>
        <div className="field"><label><input type="checkbox" checked={f.autoSubmit} onChange={(e) => setF({ ...f, autoSubmit: e.target.checked })} /> Send each invoice straight to approval</label></div>
        <LinesEditor lines={lines} setLines={setLines} currency="NGN" vatRate={Number(f.vatRate) || 0} />
      </div>
      {r?.invoices?.length > 0 && <div style={{ marginTop: 14 }}><strong>Invoices raised</strong>
        <table className="data-table" style={{ cursor: 'default', marginTop: 6 }}><tbody>{r.invoices.map((i: any) => <tr key={i._id}><td>{i.invoiceNo}</td><td>{fdate(i.issueDate)}</td><td style={num}>{money(i.total, i.currency)}</td><td><Badge tone={TONE[i.status] || 'neutral'}>{label(i.status)}</Badge></td></tr>)}</tbody></table></div>}
    </Modal>
  );
}
