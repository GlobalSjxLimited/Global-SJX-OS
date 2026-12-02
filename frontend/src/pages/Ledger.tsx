import { useMemo, useState } from 'react';
import { Plus, Lock, Undo2, Trash2, CheckCircle2, Database } from 'lucide-react';
import { api, apiErrorMessage } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { useApi } from '@/lib/useApi';
import { PageHead, Tabs, Empty, Loading, ErrorNote } from '@/components/ui/PageHead';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { money, fdate, label } from '@/lib/format';

const TYPE_ORDER = ['asset', 'liability', 'equity', 'income', 'expense'];

export function Ledger() {
  const [tab, setTab] = useState<'accounts' | 'journals' | 'books'>('accounts');
  return (
    <div className="page-enter">
      <PageHead title="Accounting" subtitle="Double-entry books. Invoices, payments and paid expense claims post here automatically; you can add your own journals." />
      <Tabs tabs={[{ key: 'accounts', label: 'Chart of accounts' }, { key: 'journals', label: 'Journals' }, { key: 'books', label: 'Opening balances & locking' }]} value={tab} onChange={(k) => setTab(k as any)} />
      {tab === 'accounts' && <Accounts />}{tab === 'journals' && <Journals />}{tab === 'books' && <Books />}
    </div>
  );
}

/* ------------------------------------------------------------ accounts */
function Accounts() {
  const { showError, showSuccess } = useToast();
  const [q, setQ] = useState(''); const [type, setType] = useState('');
  const { data, loading, error, reload } = useApi<any[]>('/ledger/accounts', { balances: 1, q: q || undefined, type: type || undefined });
  const meta = useApi<any>('/ledger/meta');
  const [edit, setEdit] = useState<any | null | 'new'>(null);
  const grouped = useMemo(() => TYPE_ORDER.map((t) => ({ t, rows: (data || []).filter((a) => a.type === t) })).filter((g) => g.rows.length), [data]);
  async function toggle(a: any) { try { await api.post(`/ledger/accounts/${a._id}/${a.isActive ? 'inactive' : 'active'}`); reload(); } catch (e) { showError(apiErrorMessage(e)); } }
  async function remove(a: any) { if (!confirm(`Delete account ${a.code} ${a.name}?`)) return; try { await api.delete(`/ledger/accounts/${a._id}`); showSuccess('Account deleted.'); reload(); } catch (e) { showError(apiErrorMessage(e)); } }
  return (
    <>
      <div className="filter-bar" style={{ marginTop: 16 }}>
        <input className="input grow" placeholder="Search code or name…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input" value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{TYPE_ORDER.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select>
        <button className="btn btn-primary" onClick={() => setEdit('new')}><Plus size={15} /> New account</button>
      </div>
      <ErrorNote message={error} />
      {loading && !data ? <Loading /> : !grouped.length ? <Empty title="No accounts match" /> : grouped.map((g) => (
        <div key={g.t} className="table-wrap" style={{ marginBottom: 16 }}>
          <table className="data-table" style={{ cursor: 'default' }}>
            <thead><tr><th style={{ width: 90 }}>Code</th><th>{label(g.t)} accounts</th><th>Type</th><th style={{ textAlign: 'right' }}>Balance</th><th style={{ width: 170 }} /></tr></thead>
            <tbody>{g.rows.map((a) => (
              <tr key={a._id} style={a.isActive ? undefined : { opacity: 0.5 }}>
                <td><code>{a.code}</code></td>
                <td><strong>{a.name}</strong>{a.isSystem && <span style={{ marginLeft: 6 }}><Badge tone="accent">system</Badge></span>}{!a.isActive && <span style={{ marginLeft: 6 }}><Badge tone="neutral">inactive</Badge></span>}{a.description && <div className="text-muted" style={{ fontSize: 11.5 }}>{a.description}</div>}</td>
                <td>{label(a.subtype)}</td>
                <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(a.balance)}</td>
                <td><div className="row-gap" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn btn-ghost btn-sm" onClick={() => setEdit(a)}>Edit</button>
                  {!a.isSystem && <button className="btn btn-ghost btn-sm" onClick={() => toggle(a)}>{a.isActive ? 'Deactivate' : 'Activate'}</button>}
                  {!a.isSystem && <button className="icon-btn" aria-label="Delete" onClick={() => remove(a)}><Trash2 size={15} /></button>}
                </div></td>
              </tr>))}</tbody>
          </table>
        </div>
      ))}
      {edit && <AccountModal account={edit === 'new' ? null : edit} subtypes={meta.data?.subtypes || []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}

function AccountModal({ account, subtypes, onClose, onSaved }: { account: any | null; subtypes: Array<{ key: string; type: string }>; onClose: () => void; onSaved: () => void }) {
  const { showError, showSuccess } = useToast();
  const [f, setF] = useState({ code: account?.code || '', name: account?.name || '', type: account?.type || 'expense', subtype: account?.subtype || 'operating_expense', description: account?.description || '' });
  const [busy, setBusy] = useState(false);
  const opts = subtypes.filter((s) => s.type === f.type);
  async function save() {
    setBusy(true);
    try { if (account) await api.patch(`/ledger/accounts/${account._id}`, f); else await api.post('/ledger/accounts', f); showSuccess('Account saved.'); onSaved(); } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title={account ? `Edit ${account.code}` : 'New account'} footer={<><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !f.code || !f.name} onClick={save}>Save</button></>}>
      <div className="form-grid">
        <div className="field"><label>Code</label><input className="input" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="e.g. 6500" /></div>
        <div className="field"><label>Name</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="field"><label>Category</label><select className="input" value={f.type} disabled={!!account?.isSystem} onChange={(e) => { const t = e.target.value; setF({ ...f, type: t, subtype: subtypes.find((s) => s.type === t)?.key || f.subtype }); }}>{TYPE_ORDER.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></div>
        <div className="field"><label>Account type</label><select className="input" value={f.subtype} disabled={!!account?.isSystem} onChange={(e) => setF({ ...f, subtype: e.target.value })}>{opts.map((s) => <option key={s.key} value={s.key}>{label(s.key)}</option>)}</select></div>
        <div className="field full"><label>Description</label><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------ journals */
function Journals() {
  const { showError, showSuccess } = useToast();
  const [q, setQ] = useState(''); const [source, setSource] = useState(''); const [status, setStatus] = useState(''); const [page, setPage] = useState(1);
  const { data, extra, loading, error, reload } = useApi<any[]>('/ledger/journals', { q: q || undefined, source: source || undefined, status: status || undefined, page });
  const [open, setOpen] = useState<string | null>(null); const [composer, setComposer] = useState<any | null>(null);
  const total = extra?.meta?.total || 0;
  return (
    <>
      <div className="filter-bar" style={{ marginTop: 16 }}>
        <input className="input grow" placeholder="Search number, memo or reference…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select className="input" value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }}><option value="">All sources</option>{['manual', 'invoice', 'invoice_payment', 'expense', 'opening_balance'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
        <select className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">Any status</option><option value="posted">Posted</option><option value="draft">Draft</option></select>
        <button className="btn btn-primary" onClick={() => setComposer({})}><Plus size={15} /> New journal</button>
      </div>
      <ErrorNote message={error} />
      {loading && !data ? <Loading /> : !data?.length ? <Empty title="No journals yet" hint="Approve an invoice or post a manual journal." /> : (
        <div className="table-wrap"><table className="data-table"><thead><tr><th>Number</th><th>Date</th><th>Memo</th><th>Source</th><th style={{ textAlign: 'right' }}>Amount</th><th>Status</th></tr></thead>
          <tbody>{data.map((j) => (
            <tr key={j._id} onClick={() => setOpen(j._id)}>
              <td><strong>{j.number}</strong></td><td>{fdate(j.date)}</td><td>{j.memo || j.reference || '—'}{j.reversalOfId && <span style={{ marginLeft: 6 }}><Badge tone="gold">reversal</Badge></span>}{j.reversedById && <span style={{ marginLeft: 6 }}><Badge tone="neutral">reversed</Badge></span>}</td>
              <td>{label(j.sourceType)}{j.sourceRef ? ` · ${j.sourceRef}` : ''}</td><td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(j.total)}</td><td><Badge tone={j.status === 'posted' ? 'success' : 'neutral'}>{label(j.status)}</Badge></td>
            </tr>))}</tbody></table></div>
      )}
      {total > 30 && <div className="row-gap" style={{ marginTop: 12, justifyContent: 'center' }}><button className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="text-muted">Page {page} of {Math.ceil(total / 30)}</span><button className="btn btn-ghost btn-sm" disabled={page * 30 >= total} onClick={() => setPage(page + 1)}>Next</button></div>}
      {open && <JournalView id={open} onClose={() => setOpen(null)} onChanged={reload} onEdit={(j) => { setOpen(null); setComposer(j); }} />}
      {composer && <Composer journal={composer._id ? composer : null} onClose={() => setComposer(null)} onSaved={() => { setComposer(null); reload(); showSuccess('Journal saved.'); }} />}
    </>
  );
}

function JournalView({ id, onClose, onChanged, onEdit }: { id: string; onClose: () => void; onChanged: () => void; onEdit: (j: any) => void }) {
  const { showError, showSuccess } = useToast();
  const { data: j, loading, reload } = useApi<any>(`/ledger/journals/${id}`);
  async function act(path: string, ok: string, method: 'post' | 'delete' = 'post', body?: any) {
    try { await (api as any)[method](`/ledger/journals/${id}${path}`, body); showSuccess(ok); onChanged(); if (method === 'delete') onClose(); else reload(); } catch (e) { showError(apiErrorMessage(e)); }
  }
  return (
    <Modal open onClose={onClose} size="wide" title={j ? `${j.number} · ${label(j.status)}` : 'Journal'}
      footer={j && <>
        {j.status === 'draft' && <><button className="btn btn-ghost" onClick={() => act('', 'Draft deleted.', 'delete')}><Trash2 size={14} /> Delete</button><button className="btn btn-ghost" onClick={() => onEdit(j)}>Edit</button><button className="btn btn-primary" onClick={() => act('/publish', 'Journal posted.')}><CheckCircle2 size={14} /> Post</button></>}
        {j.status === 'posted' && !j.reversedById && !j.reversalOfId && <button className="btn btn-ghost" onClick={() => { const reason = prompt('Why is this being reversed?') ; if (reason !== null) act('/reverse', 'Reversal posted.', 'post', { reason }); }}><Undo2 size={14} /> Reverse</button>}
        <button className="btn btn-ghost" onClick={onClose}>Close</button></>}>
      {loading || !j ? <Loading /> : (
        <>
          <div className="text-muted" style={{ marginBottom: 10 }}>{fdate(j.date)} · {label(j.sourceType)}{j.sourceRef ? ` · ${j.sourceRef}` : ''}{j.memo ? ` — ${j.memo}` : ''}</div>
          <table className="data-table" style={{ cursor: 'default' }}><thead><tr><th>Account</th><th>Description</th><th style={{ textAlign: 'right' }}>Debit</th><th style={{ textAlign: 'right' }}>Credit</th></tr></thead>
            <tbody>{j.lines.map((l: any) => <tr key={l._id}><td>{l.accountId?.code} {l.accountId?.name}</td><td>{l.description || ''}{l.partyName ? ` · ${l.partyName}` : ''}</td><td style={{ textAlign: 'right' }}>{l.debit ? money(l.debit) : ''}</td><td style={{ textAlign: 'right' }}>{l.credit ? money(l.credit) : ''}</td></tr>)}
              <tr><td colSpan={2}><strong>Total</strong></td><td style={{ textAlign: 'right' }}><strong>{money(j.total)}</strong></td><td style={{ textAlign: 'right' }}><strong>{money(j.total)}</strong></td></tr></tbody></table>
        </>
      )}
    </Modal>
  );
}

interface Ln { accountId: string; debit: string; credit: string; description: string }
function Composer({ journal, onClose, onSaved }: { journal: any | null; onClose: () => void; onSaved: () => void }) {
  const { showError } = useToast();
  const accounts = useApi<any[]>('/ledger/accounts', { active: 1 });
  const [date, setDate] = useState(journal ? new Date(journal.date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10));
  const [memo, setMemo] = useState(journal?.memo || ''); const [reference, setReference] = useState(journal?.reference || '');
  const [lines, setLines] = useState<Ln[]>(journal ? journal.lines.map((l: any) => ({ accountId: String(l.accountId?._id || l.accountId), debit: l.debit ? String(l.debit) : '', credit: l.credit ? String(l.credit) : '', description: l.description || '' })) : [{ accountId: '', debit: '', credit: '', description: '' }, { accountId: '', debit: '', credit: '', description: '' }]);
  const [busy, setBusy] = useState(false);
  const dr = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0); const cr = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
  const diff = Math.round((dr - cr) * 100) / 100; const balanced = diff === 0 && dr > 0;
  const set = (i: number, patch: Partial<Ln>) => setLines(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  async function save(status: 'draft' | 'posted') {
    setBusy(true);
    try {
      const body = { date, memo: memo || undefined, reference: reference || undefined, status, lines: lines.filter((l) => l.accountId && (Number(l.debit) || Number(l.credit))).map((l) => ({ accountId: l.accountId, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, description: l.description || undefined })) };
      if (journal) await api.put(`/ledger/journals/${journal._id}`, body); else await api.post('/ledger/journals', body);
      onSaved();
    } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} size="wide" title={journal ? `Edit ${journal.number}` : 'New journal'}
      footer={<><span className={balanced ? 'text-muted' : ''} style={{ marginRight: 'auto', color: balanced ? undefined : 'var(--danger, #d33)' }}>{balanced ? `Balanced · ${money(dr)}` : `Out of balance by ${money(Math.abs(diff))}`}</span><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn btn-ghost" disabled={busy || !balanced} onClick={() => save('draft')}>Save draft</button><button className="btn btn-primary" disabled={busy || !balanced} onClick={() => save('posted')}>Post journal</button></>}>
      <div className="form-grid">
        <div className="field"><label>Date</label><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="field"><label>Reference</label><input className="input" value={reference} onChange={(e) => setReference(e.target.value)} /></div>
        <div className="field full"><label>Memo</label><input className="input" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="What is this entry for?" /></div>
      </div>
      <table className="data-table" style={{ cursor: 'default', marginTop: 12 }}><thead><tr><th>Account</th><th>Description</th><th style={{ width: 130 }}>Debit</th><th style={{ width: 130 }}>Credit</th><th style={{ width: 36 }} /></tr></thead>
        <tbody>{lines.map((l, i) => (
          <tr key={i}>
            <td><select className="input" value={l.accountId} onChange={(e) => set(i, { accountId: e.target.value })}><option value="">Select account…</option>{(accounts.data || []).map((a) => <option key={a._id} value={a._id}>{a.code} · {a.name}</option>)}</select></td>
            <td><input className="input" value={l.description} onChange={(e) => set(i, { description: e.target.value })} /></td>
            <td><input className="input" type="number" min="0" step="0.01" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} /></td>
            <td><input className="input" type="number" min="0" step="0.01" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} /></td>
            <td>{lines.length > 2 && <button className="icon-btn" aria-label="Remove line" onClick={() => setLines(lines.filter((_, k) => k !== i))}><Trash2 size={14} /></button>}</td>
          </tr>))}</tbody></table>
      <button className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => setLines([...lines, { accountId: '', debit: diff < 0 ? String(-diff) : '', credit: diff > 0 ? String(diff) : '', description: '' }])}><Plus size={14} /> Add line</button>
    </Modal>
  );
}

/* ----------------------------------------------- locking, opening, backfill */
function Books() {
  const { showError, showSuccess } = useToast();
  const settings = useApi<any>('/ledger/settings'); const accounts = useApi<any[]>('/ledger/accounts', { active: 1 });
  const [lock, setLock] = useState(''); const [reason, setReason] = useState('');
  const [obDate, setObDate] = useState(`${new Date().getFullYear()}-01-01`); const [ob, setOb] = useState<Array<{ accountId: string; debit: string; credit: string }>>([{ accountId: '', debit: '', credit: '' }]);
  const [busy, setBusy] = useState(false);
  const lockDate = settings.data?.lockDate ? new Date(settings.data.lockDate).toISOString().slice(0, 10) : '';
  async function run<T>(fn: () => Promise<T>, ok: (r: T) => string) { setBusy(true); try { const r = await fn(); showSuccess(ok(r)); settings.reload(); } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); } }
  return (
    <div style={{ display: 'grid', gap: 18, marginTop: 16 }}>
      <div className="card">
        <h3 style={{ marginBottom: 6 }}><Lock size={16} style={{ verticalAlign: '-3px' }} /> Lock the books</h3>
        <p className="text-muted">Nothing can be posted, edited or reversed on or before the lock date. Use it after a month or year is closed.</p>
        <p>{lockDate ? <>Currently locked up to <strong>{fdate(lockDate)}</strong>{settings.data?.lockReason ? ` — ${settings.data.lockReason}` : ''}.</> : 'The books are open.'}</p>
        <div className="row-gap"><input className="input" type="date" value={lock} onChange={(e) => setLock(e.target.value)} /><input className="input grow" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn btn-primary" disabled={busy || !lock} onClick={() => run(() => api.put('/ledger/settings', { lockDate: lock, lockReason: reason || undefined }), () => 'Books locked.')}>Lock</button>
          {lockDate && <button className="btn btn-ghost" disabled={busy} onClick={() => run(() => api.put('/ledger/settings', { lockDate: null }), () => 'Lock removed.')}>Remove lock</button>}</div>
      </div>
      <div className="card">
        <h3 style={{ marginBottom: 6 }}><Database size={16} style={{ verticalAlign: '-3px' }} /> Post existing invoices and expenses</h3>
        <p className="text-muted">Invoices approved, payments recorded and expense claims paid before the ledger existed have no journals yet. This posts them. Safe to run again — nothing is posted twice.</p>
        <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.post('/ledger/backfill'), (r: any) => `Posted ${r.data.data.invoices} invoices, ${r.data.data.payments} payments and ${r.data.data.expenses} expense claims${r.data.data.errors.length ? ` (${r.data.data.errors.length} problems)` : ''}.`)}>Post now</button>
      </div>
      <div className="card">
        <h3 style={{ marginBottom: 6 }}>Opening balances</h3>
        <p className="text-muted">Enter what each account held on the day you start. Any difference goes to “Opening Balance Equity”. This can be done once.</p>
        <div className="field" style={{ maxWidth: 200 }}><label>As at</label><input className="input" type="date" value={obDate} onChange={(e) => setObDate(e.target.value)} /></div>
        <table className="data-table" style={{ cursor: 'default', marginTop: 8 }}><thead><tr><th>Account</th><th style={{ width: 150 }}>Debit</th><th style={{ width: 150 }}>Credit</th></tr></thead>
          <tbody>{ob.map((l, i) => <tr key={i}>
            <td><select className="input" value={l.accountId} onChange={(e) => setOb(ob.map((x, k) => (k === i ? { ...x, accountId: e.target.value } : x)))}><option value="">Select account…</option>{(accounts.data || []).map((a) => <option key={a._id} value={a._id}>{a.code} · {a.name}</option>)}</select></td>
            <td><input className="input" type="number" min="0" value={l.debit} onChange={(e) => setOb(ob.map((x, k) => (k === i ? { ...x, debit: e.target.value, credit: '' } : x)))} /></td>
            <td><input className="input" type="number" min="0" value={l.credit} onChange={(e) => setOb(ob.map((x, k) => (k === i ? { ...x, credit: e.target.value, debit: '' } : x)))} /></td></tr>)}</tbody></table>
        <div className="row-gap" style={{ marginTop: 8 }}><button className="btn btn-ghost btn-sm" onClick={() => setOb([...ob, { accountId: '', debit: '', credit: '' }])}><Plus size={14} /> Add account</button>
          <button className="btn btn-primary" disabled={busy || !ob.some((l) => l.accountId && (Number(l.debit) || Number(l.credit)))} onClick={() => run(() => api.post('/ledger/opening-balances', { date: obDate, lines: ob.filter((l) => l.accountId).map((l) => ({ accountId: l.accountId, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0 })) }), () => 'Opening balances posted.')}>Post opening balances</button></div>
      </div>
    </div>
  );
}
