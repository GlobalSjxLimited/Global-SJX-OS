import { useEffect, useMemo, useRef, useState } from 'react';
import { Upload, Wand2, Plus, Trash2 } from 'lucide-react';
import { api, apiErrorMessage } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { useApi } from '@/lib/useApi';
import { PageHead, Tabs, Empty, Loading, ErrorNote } from '@/components/ui/PageHead';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { money, fdate, label, toInputDate } from '@/lib/format';

const num = { textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' as const };
const TONE: Record<string, 'success' | 'gold' | 'danger' | 'neutral' | 'accent'> = { unmatched: 'gold', matched: 'success', categorized: 'success', excluded: 'neutral' };
const STATUS_LABEL: Record<string, string> = { unmatched: 'Needs attention', matched: 'Matched', categorized: 'Booked', excluded: 'Excluded' };

export function Banking() {
  const banks = useApi<any[]>('/bank-accounts');
  const usable = useMemo(() => (banks.data || []).filter((b) => b.status === 'active' && b.currency === 'NGN'), [banks.data]);
  const [bank, setBank] = useState(''); const [tab, setTab] = useState<'txns' | 'import' | 'rules' | 'reconcile'>('txns');
  useEffect(() => { if (!bank && usable[0]) setBank(usable[0]._id); }, [usable, bank]);
  const sum = useApi<any>(bank ? '/banking/summary' : null, { bankAccountId: bank });
  const [tick, setTick] = useState(0); const refresh = () => { setTick((t) => t + 1); sum.reload(); };
  return (
    <div className="page-enter">
      <PageHead title="Banking" subtitle="Bring in your bank statement, match each line to what the books already know, book the rest, then reconcile to the closing balance." />
      {banks.loading && !banks.data ? <Loading /> : !usable.length ? <Empty title="No active naira bank account" hint="Add and approve a naira bank account under Bank Accounts first. Foreign-currency accounts are not supported here yet." /> : (<>
        <div className="filter-bar">
          <select className="input" value={bank} onChange={(e) => setBank(e.target.value)}>{usable.map((b) => <option key={b._id} value={b._id}>{b.bankName} · {b.accountName} ····{b.accountLast4}</option>)}</select>
          {sum.data && <span className="text-muted grow">Ledger balance <strong>{money(sum.data.ledgerBalance)}</strong> · {sum.data.counts.unmatched} need attention · {sum.data.readyToReconcile} ready to reconcile{sum.data.lastReconciled ? ` · last reconciled to ${fdate(sum.data.lastReconciled.statementDate)}` : ''}</span>}
        </div>
        <Tabs tabs={[{ key: 'txns', label: 'Transactions' }, { key: 'import', label: 'Import statement' }, { key: 'rules', label: 'Rules' }, { key: 'reconcile', label: 'Reconcile' }]} value={tab} onChange={(k) => setTab(k as any)} />
        <div style={{ marginTop: 16 }}>
          {tab === 'txns' && bank && <Txns key={bank + tick} bank={bank} onChanged={refresh} />}
          {tab === 'import' && bank && <ImportTab bank={bank} onDone={() => { refresh(); setTab('txns'); }} />}
          {tab === 'rules' && <Rules banks={usable} />}
          {tab === 'reconcile' && bank && <Reconcile key={bank + tick} bank={bank} onChanged={refresh} />}
        </div>
      </>)}
    </div>
  );
}

function useAccounts() { const a = useApi<any[]>('/ledger/accounts'); return useMemo(() => (a.data || []).filter((x) => x.isActive && x.subtype !== 'bank'), [a.data]); }

/* ----------------------------------------------------------- transactions */
function Txns({ bank, onChanged }: { bank: string; onChanged: () => void }) {
  const { showError, showSuccess } = useToast();
  const [status, setStatus] = useState(''); const [q, setQ] = useState(''); const [page, setPage] = useState(1);
  const { data, extra, loading, error, reload } = useApi<any[]>('/banking/transactions', { bankAccountId: bank, status: status || undefined, q: q || undefined, page, limit: 50 });
  const [act, setAct] = useState<{ kind: 'match' | 'book'; t: any } | null>(null); const [adding, setAdding] = useState(false); const [busy, setBusy] = useState(false);
  const done = () => { reload(); onChanged(); };
  async function post(path: string, body: any, ok: string) { setBusy(true); try { await api.post(path, body); showSuccess(ok); done(); } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); } }
  return (<>
    <div className="filter-bar">
      <input className="input grow" placeholder="Search description or reference…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      <select className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All lines</option>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <button className="btn btn-ghost" disabled={busy} onClick={async () => { setBusy(true); try { const r = await api.post('/banking/auto-match', { bankAccountId: bank }); const d = r.data.data; showSuccess(`Checked ${d.checked}: ${d.matched} matched, ${d.suggested} suggested, ${d.posted} booked by rules.`); done(); } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); } }}><Wand2 size={15} /> Run matching</button>
      <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={15} /> Add line</button>
    </div>
    <ErrorNote message={error} />
    {loading && !data ? <Loading /> : !data?.length ? <Empty title="No statement lines yet" hint="Import a statement, or add a line by hand." /> : (
      <div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}>
        <thead><tr><th>Date</th><th>Description</th><th style={num}>Money in</th><th style={num}>Money out</th><th>Status</th><th style={{ width: 250 }} /></tr></thead>
        <tbody>{data.map((t) => (
          <tr key={t._id}>
            <td>{fdate(t.date)}</td>
            <td><div>{t.description || '—'}</div><div className="text-muted">{t.reference}{t.status === 'matched' && ` · ledger ${t.matchedJournalNo}`}{t.status === 'categorized' && ` · ${t.categoryName} (${t.postedJournalNo})`}{t.status === 'unmatched' && t.suggestedAccountName && ` · suggested: ${t.suggestedAccountName}`}{t.status === 'excluded' && ` · ${t.excludeReason}`}</div></td>
            <td style={num}>{t.amount > 0 ? money(t.amount) : ''}</td><td style={num}>{t.amount < 0 ? money(-t.amount) : ''}</td>
            <td><Badge tone={TONE[t.status]}>{STATUS_LABEL[t.status]}</Badge>{t.reconciliationId && <span className="text-muted"> · reconciled</span>}</td>
            <td><div className="row-gap" style={{ justifyContent: 'flex-end' }}>
              {t.status === 'unmatched' && <><button className="btn btn-ghost btn-sm" onClick={() => setAct({ kind: 'match', t })}>Match</button><button className="btn btn-primary btn-sm" onClick={() => setAct({ kind: 'book', t })}>Book it</button>
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => { const reason = prompt('Why exclude this line? (for example, duplicate)'); if (reason) post(`/banking/transactions/${t._id}/exclude`, { reason }, 'Excluded.'); }}>Exclude</button></>}
              {['matched', 'categorized'].includes(t.status) && !t.reconciliationId && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => { if (confirm(t.status === 'categorized' ? 'Undo this? The journal it created will be reversed.' : 'Undo this match?')) post(`/banking/transactions/${t._id}/unmatch`, {}, 'Undone.'); }}>Undo</button>}
              {t.status === 'excluded' && <><button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => post(`/banking/transactions/${t._id}/restore`, {}, 'Restored.')}>Restore</button>
                <button className="icon-btn" aria-label="Delete line" onClick={async () => { if (!confirm('Delete this line?')) return; try { await api.delete(`/banking/transactions/${t._id}`); done(); } catch (e) { showError(apiErrorMessage(e)); } }}><Trash2 size={15} /></button></>}
            </div></td>
          </tr>))}</tbody>
      </table></div>)}
    {extra?.pages > 1 && <div className="row-gap" style={{ marginTop: 12, justifyContent: 'center' }}><button className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="text-muted">Page {page} of {extra.pages}</span><button className="btn btn-ghost btn-sm" disabled={page >= extra.pages} onClick={() => setPage(page + 1)}>Next</button></div>}
    {act?.kind === 'match' && <MatchModal t={act.t} onClose={() => setAct(null)} onDone={() => { setAct(null); done(); }} />}
    {act?.kind === 'book' && <BookModal t={act.t} onClose={() => setAct(null)} onDone={() => { setAct(null); done(); }} />}
    {adding && <AddModal bank={bank} onClose={() => setAdding(false)} onDone={() => { setAdding(false); done(); }} />}
  </>);
}

function MatchModal({ t, onClose, onDone }: { t: any; onClose: () => void; onDone: () => void }) {
  const { showError, showSuccess } = useToast(); const s = useApi<any[]>(`/banking/transactions/${t._id}/suggestions`); const [busy, setBusy] = useState(false);
  async function go(journalId: string) { setBusy(true); try { await api.post(`/banking/transactions/${t._id}/match`, { journalId }); showSuccess('Matched.'); onDone(); } catch (e) { showError(apiErrorMessage(e)); setBusy(false); } }
  return (<Modal open onClose={onClose} title="Match to a ledger entry" footer={<button className="btn btn-ghost" onClick={onClose}>Close</button>}>
    <p className="text-muted">{fdate(t.date)} · {t.description} · <strong>{money(t.amount)}</strong></p>
    {s.loading && !s.data ? <Loading /> : !s.data?.length ? <Empty title="No ledger entry for this amount" hint="If the books have nothing for it, use Book it to record it from this line." /> : (
      <table className="data-table" style={{ cursor: 'default' }}><thead><tr><th>Entry</th><th>Date</th><th>What</th><th /></tr></thead>
        <tbody>{s.data.map((c) => <tr key={c.journalId}><td>{c.number}</td><td>{fdate(c.date)}{c.dayDiff ? ` (${c.dayDiff}d apart)` : ''}</td><td>{c.memo || c.sourceRef}</td><td><button className="btn btn-primary btn-sm" disabled={busy} onClick={() => go(c.journalId)}>Match</button></td></tr>)}</tbody></table>)}
  </Modal>);
}

function BookModal({ t, onClose, onDone }: { t: any; onClose: () => void; onDone: () => void }) {
  const { showError, showSuccess } = useToast(); const accounts = useAccounts(); const [accountId, setAccountId] = useState(t.suggestedAccountId || ''); const [memo, setMemo] = useState(t.description || ''); const [busy, setBusy] = useState(false);
  async function go() { setBusy(true); try { await api.post(`/banking/transactions/${t._id}/categorize`, { accountId, memo }); showSuccess('Booked to the ledger.'); onDone(); } catch (e) { showError(apiErrorMessage(e)); setBusy(false); } }
  return (<Modal open onClose={onClose} title="Book this line to the ledger" footer={<><button className="btn btn-ghost" onClick={onClose}>Close</button><button className="btn btn-primary" disabled={busy || !accountId} onClick={go}>Book it</button></>}>
    <p className="text-muted">{fdate(t.date)} · {t.description} · <strong>{money(t.amount)}</strong>. This creates a journal between the bank and the account you pick: {t.amount > 0 ? 'money in is credited to it' : 'money out is debited to it'}.</p>
    <div className="form-grid">
      <div className="field full"><label>{t.amount > 0 ? 'Where did this money come from?' : 'What was this money spent on?'}</label>
        <select className="input" value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">Choose a ledger account…</option>{accounts.map((a) => <option key={a._id} value={a._id}>{a.code} · {a.name}</option>)}</select></div>
      <div className="field full"><label>Memo</label><input className="input" value={memo} onChange={(e) => setMemo(e.target.value)} /></div>
    </div></Modal>);
}

function AddModal({ bank, onClose, onDone }: { bank: string; onClose: () => void; onDone: () => void }) {
  const { showError, showSuccess } = useToast(); const [f, setF] = useState({ date: toInputDate(new Date()), description: '', reference: '', amount: '', dir: 'out' }); const [busy, setBusy] = useState(false);
  async function go() { setBusy(true); try { const a = Math.abs(Number(f.amount)); await api.post('/banking/transactions', { bankAccountId: bank, date: f.date, description: f.description, reference: f.reference || undefined, amount: f.dir === 'in' ? a : -a }); showSuccess('Line added.'); onDone(); } catch (e) { showError(apiErrorMessage(e)); setBusy(false); } }
  return (<Modal open onClose={onClose} title="Add a statement line" footer={<><button className="btn btn-ghost" onClick={onClose}>Close</button><button className="btn btn-primary" disabled={busy || !f.description.trim() || !(Number(f.amount) > 0)} onClick={go}>Add</button></>}>
    <div className="form-grid">
      <div className="field"><label>Date</label><input className="input" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></div>
      <div className="field"><label>Direction</label><select className="input" value={f.dir} onChange={(e) => setF({ ...f, dir: e.target.value })}><option value="out">Money out</option><option value="in">Money in</option></select></div>
      <div className="field full"><label>Description</label><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
      <div className="field"><label>Amount</label><input className="input" type="number" min={0} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
      <div className="field"><label>Reference</label><input className="input" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></div>
    </div></Modal>);
}

/* ----------------------------------------------------------------- import */
const FIELDS: Array<[string, string]> = [['date', 'Date'], ['description', 'Description'], ['reference', 'Reference'], ['debit', 'Money out (debit)'], ['credit', 'Money in (credit)'], ['amount', 'Single signed amount'], ['balance', 'Balance']];
function ImportTab({ bank, onDone }: { bank: string; onDone: () => void }) {
  const { showError, showSuccess } = useToast(); const file = useRef<HTMLInputElement>(null);
  const [csv, setCsv] = useState(''); const [name, setName] = useState(''); const [mapping, setMapping] = useState<Record<string, number | undefined>>({}); const [dateOrder, setDateOrder] = useState<'dmy' | 'mdy'>('dmy'); const [prev, setPrev] = useState<any>(null); const [busy, setBusy] = useState(false);
  const payload = (preview: boolean) => ({ bankAccountId: bank, csv, preview, dateOrder, mapping: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v !== undefined)) });
  async function run(preview: boolean) {
    setBusy(true);
    try {
      const r = await api.post('/banking/import', payload(preview)); const d = r.data.data; setPrev(d);
      if (preview) setMapping((m) => (Object.keys(m).length ? m : Object.fromEntries(Object.entries(d.mapping || {}).filter(([, v]) => v !== undefined) as any)));
      else { showSuccess(`Imported ${d.imported} lines: ${d.matched} matched, ${d.suggested} suggested, ${d.posted} booked by rules.`); onDone(); }
    } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); }
  }
  function pick(f?: File | null) { if (!f) return; if (f.size > 1_700_000) return showError('That file is too large. Split it into smaller periods.'); const rd = new FileReader(); rd.onload = () => { setCsv(String(rd.result || '')); setName(f.name); setPrev(null); setMapping({}); }; rd.readAsText(f); }
  useEffect(() => { if (csv) run(true); /* eslint-disable-next-line */ }, [csv, dateOrder]);
  return (<>
    <div className="filter-bar"><input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => pick(e.target.files?.[0])} /><button className="btn btn-primary" onClick={() => file.current?.click()}><Upload size={15} /> Choose CSV file</button><span className="text-muted grow">{name || 'Download the statement from your bank as CSV. Columns are detected automatically, and you can correct them below.'}</span></div>
    {prev && (<>
      <div className="card" style={{ padding: 14 }}>
        <strong>How the file was read</strong>
        <div className="form-grid" style={{ marginTop: 8 }}>
          {FIELDS.map(([k, l]) => <div className="field" key={k}><label>{l}</label><select className="input" value={mapping[k] ?? ''} onChange={(e) => setMapping({ ...mapping, [k]: e.target.value === '' ? undefined : Number(e.target.value) })}><option value="">Not in file</option>{(prev.header || []).map((h: string, i: number) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}</select></div>)}
          <div className="field"><label>Dates are written as</label><select className="input" value={dateOrder} onChange={(e) => setDateOrder(e.target.value as any)}><option value="dmy">Day / Month / Year</option><option value="mdy">Month / Day / Year</option></select></div>
        </div>
        <div className="row-gap" style={{ marginTop: 8 }}><button className="btn btn-ghost" disabled={busy} onClick={() => run(true)}>Re-read with these columns</button></div>
      </div>
      <p style={{ margin: '12px 0' }}><strong>{prev.total}</strong> readable lines · <strong>{prev.toImport}</strong> new · {prev.duplicates} already imported{prev.errors?.length ? ` · ${prev.errors.length} problem line${prev.errors.length > 1 ? 's' : ''}` : ''}</p>
      {prev.errors?.length > 0 && <div className="card" style={{ padding: 10, marginBottom: 10 }}>{prev.errors.slice(0, 6).map((e: any, i: number) => <div key={i} className="text-muted">{e.line ? `Line ${e.line}: ` : ''}{e.error}</div>)}</div>}
      {prev.sample?.length > 0 && <div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}><thead><tr><th>Date</th><th>Description</th><th>Reference</th><th style={num}>Amount</th></tr></thead><tbody>{prev.sample.map((r: any, i: number) => <tr key={i}><td>{fdate(r.date)}</td><td>{r.description}</td><td>{r.reference}</td><td style={{ ...num, color: r.amount < 0 ? 'var(--danger)' : undefined }}>{money(r.amount)}</td></tr>)}</tbody></table></div>}
      <div className="row-gap" style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={busy || !prev.toImport} onClick={() => run(false)}>Import {prev.toImport} {prev.toImport === 1 ? "line" : "lines"}</button></div>
    </>)}
  </>);
}

/* ------------------------------------------------------------------ rules */
function Rules({ banks }: { banks: any[] }) {
  const { data, loading, error, reload } = useApi<any[]>('/banking/rules'); const [edit, setEdit] = useState<any | 'new' | null>(null); const { showError } = useToast();
  return (<>
    <div className="filter-bar"><span className="text-muted grow">When a statement line looks like this, suggest booking it to that account. Switch on auto-post to book it without asking.</span><button className="btn btn-primary" onClick={() => setEdit('new')}><Plus size={15} /> New rule</button></div>
    <ErrorNote message={error} />
    {loading && !data ? <Loading /> : !data?.length ? <Empty title="No rules yet" hint="Rules save time on repeat items like bank charges and interest." /> : (
      <div className="table-wrap"><table className="data-table"><thead><tr><th>Rule</th><th>When</th><th>Books to</th><th>Used</th><th /></tr></thead>
        <tbody>{data.map((r) => <tr key={r._id} onClick={() => setEdit(r)}><td><strong>{r.name}</strong>{!r.active && <span className="text-muted"> (off)</span>}</td>
          <td>{r.direction === 'in' ? 'Money in' : r.direction === 'out' ? 'Money out' : 'Any'}{r.contains?.length ? ` · contains ${r.contains.join(' / ')}` : ''}{r.amountMin != null || r.amountMax != null ? ` · ${r.amountMin ?? 0}–${r.amountMax ?? '∞'}` : ''}</td>
          <td>{r.accountName}{r.autoPost && <> <Badge tone="gold">Auto-post</Badge></>}</td><td>{r.timesApplied}</td>
          <td><button className="icon-btn" aria-label="Delete rule" onClick={async (e) => { e.stopPropagation(); if (!confirm('Delete this rule?')) return; try { await api.delete(`/banking/rules/${r._id}`); reload(); } catch (x) { showError(apiErrorMessage(x)); } }}><Trash2 size={15} /></button></td></tr>)}</tbody></table></div>)}
    {edit && <RuleModal rule={edit === 'new' ? null : edit} banks={banks} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
  </>);
}
function RuleModal({ rule, banks, onClose, onSaved }: { rule: any | null; banks: any[]; onClose: () => void; onSaved: () => void }) {
  const { showError, showSuccess } = useToast(); const accounts = useAccounts(); const [busy, setBusy] = useState(false);
  const [f, setF] = useState<any>({ name: rule?.name || '', bankAccountId: rule?.bankAccountId || '', direction: rule?.direction || 'any', contains: (rule?.contains || []).join(', '), amountMin: rule?.amountMin ?? '', amountMax: rule?.amountMax ?? '', accountId: rule?.accountId || '', memo: rule?.memo || '', autoPost: !!rule?.autoPost, priority: rule?.priority ?? 100, active: rule?.active ?? true });
  async function save() {
    setBusy(true);
    try {
      const body = { name: f.name, bankAccountId: f.bankAccountId || null, direction: f.direction, contains: String(f.contains).split(',').map((s) => s.trim()).filter(Boolean), amountMin: f.amountMin === '' ? null : Number(f.amountMin), amountMax: f.amountMax === '' ? null : Number(f.amountMax), accountId: f.accountId, memo: f.memo || undefined, autoPost: f.autoPost, priority: Number(f.priority), active: f.active };
      if (rule) await api.put(`/banking/rules/${rule._id}`, body); else await api.post('/banking/rules', body); showSuccess('Rule saved.'); onSaved();
    } catch (e) { showError(apiErrorMessage(e)); setBusy(false); }
  }
  return (<Modal open onClose={onClose} title={rule ? 'Edit rule' : 'New rule'} footer={<><button className="btn btn-ghost" onClick={onClose}>Close</button><button className="btn btn-primary" disabled={busy || !f.name || !f.accountId} onClick={save}>Save</button></>}>
    <div className="form-grid">
      <div className="field full"><label>Name</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Bank charges" /></div>
      <div className="field"><label>Money</label><select className="input" value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="any">In or out</option><option value="in">Coming in</option><option value="out">Going out</option></select></div>
      <div className="field"><label>Bank account</label><select className="input" value={f.bankAccountId} onChange={(e) => setF({ ...f, bankAccountId: e.target.value })}><option value="">All accounts</option>{banks.map((b) => <option key={b._id} value={b._id}>{b.bankName} ····{b.accountLast4}</option>)}</select></div>
      <div className="field full"><label>Description contains any of (comma separated)</label><input className="input" value={f.contains} onChange={(e) => setF({ ...f, contains: e.target.value })} placeholder="charge, cot fee, sms alert" /></div>
      <div className="field"><label>Amount from</label><input className="input" type="number" min={0} value={f.amountMin} onChange={(e) => setF({ ...f, amountMin: e.target.value })} /></div>
      <div className="field"><label>Amount up to</label><input className="input" type="number" min={0} value={f.amountMax} onChange={(e) => setF({ ...f, amountMax: e.target.value })} /></div>
      <div className="field full"><label>Book to account</label><select className="input" value={f.accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}><option value="">Choose…</option>{accounts.map((a) => <option key={a._id} value={a._id}>{a.code} · {a.name}</option>)}</select></div>
      <div className="field"><label>Priority (lowest first)</label><input className="input" type="number" min={1} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })} /></div>
      <div className="field"><label><input type="checkbox" checked={f.autoPost} onChange={(e) => setF({ ...f, autoPost: e.target.checked })} /> Auto-post (no confirmation)</label><label><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active</label></div>
    </div></Modal>);
}

/* -------------------------------------------------------------- reconcile */
function Reconcile({ bank, onChanged }: { bank: string; onChanged: () => void }) {
  const { showError, showSuccess } = useToast();
  const [date, setDate] = useState(toInputDate(new Date())); const [end, setEnd] = useState(''); const [opening, setOpening] = useState('0'); const [busy, setBusy] = useState(false);
  const prev = useApi<any>(end !== '' && date ? '/banking/reconcile/preview' : null, { bankAccountId: bank, statementDate: date, statementEndingBalance: end, openingBalance: opening });
  const hist = useApi<any[]>('/banking/reconciliations', { bankAccountId: bank }); const p = prev.data;
  async function go() { setBusy(true); try { await api.post('/banking/reconcile', { bankAccountId: bank, statementDate: date, statementEndingBalance: Number(end), openingBalance: Number(opening) }); showSuccess('Reconciled.'); setEnd(''); hist.reload(); onChanged(); } catch (e) { showError(apiErrorMessage(e)); } finally { setBusy(false); } }
  const latest = (hist.data || []).find((r) => r.status === 'completed');
  return (<>
    <div className="card" style={{ padding: 14 }}>
      <div className="form-grid">
        <div className="field"><label>Statement closing date</label><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="field"><label>Closing balance on the statement</label><input className="input" type="number" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
        {p?.firstTime && <div className="field"><label>Opening balance (first reconciliation only)</label><input className="input" type="number" value={opening} onChange={(e) => setOpening(e.target.value)} /></div>}
      </div>
      <ErrorNote message={prev.error} />
      {p && (<div style={{ marginTop: 10 }}>
        <div className="text-muted">Opening {money(p.openingBalance)} + {p.count} cleared lines {money(p.clearedNet)} = <strong>{money(p.computedEnding)}</strong> · statement says <strong>{money(p.statementEndingBalance)}</strong></div>
        <div style={{ marginTop: 6 }}>{p.balanced ? <Badge tone="success">Agrees. Difference 0.00</Badge> : <Badge tone="danger">Difference {money(p.difference)}</Badge>}</div>
        {p.unmatchedBefore > 0 && <div className="text-muted" style={{ marginTop: 6 }}>{p.unmatchedBefore} line{p.unmatchedBefore > 1 ? 's' : ''} up to this date still need matching or booking and are not counted.</div>}
        {p.transactions.length > 0 && <div className="table-wrap" style={{ marginTop: 10, maxHeight: 260, overflow: 'auto' }}><table className="data-table" style={{ cursor: 'default' }}><tbody>{p.transactions.map((t: any) => <tr key={t._id}><td>{fdate(t.date)}</td><td>{t.description}</td><td style={num}>{money(t.amount)}</td></tr>)}</tbody></table></div>}
        <div className="row-gap" style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={busy || !p.balanced || !p.count} onClick={go}>Reconcile {p.count} {p.count === 1 ? "line" : "lines"}</button></div>
      </div>)}
    </div>
    <h3 style={{ margin: '20px 0 8px' }}>Past reconciliations</h3>
    {!hist.data?.length ? <Empty title="None yet" /> : (<div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}><thead><tr><th>Statement date</th><th style={num}>Opening</th><th style={num}>Closing</th><th style={num}>Lines</th><th>By</th><th>Status</th><th /></tr></thead>
      <tbody>{hist.data.map((r) => <tr key={r._id}><td>{fdate(r.statementDate)}</td><td style={num}>{money(r.openingBalance)}</td><td style={num}>{money(r.statementEndingBalance)}</td><td style={num}>{r.count}</td><td>{r.completedByName}</td><td><Badge tone={r.status === 'completed' ? 'success' : 'neutral'}>{label(r.status)}</Badge></td>
        <td>{latest && latest._id === r._id && <button className="btn btn-ghost btn-sm" onClick={async () => { if (!confirm('Undo the latest reconciliation? Its lines become unreconciled.')) return; try { await api.post(`/banking/reconciliations/${r._id}/undo`, {}); hist.reload(); onChanged(); } catch (e) { showError(apiErrorMessage(e)); } }}>Undo</button>}</td></tr>)}</tbody></table></div>)}
  </>);
}
