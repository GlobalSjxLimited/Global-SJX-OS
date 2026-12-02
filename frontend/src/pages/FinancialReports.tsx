import { useState } from 'react';
import { Download } from 'lucide-react';
import { api, apiErrorMessage } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { useApi } from '@/lib/useApi';
import { PageHead, Tabs, Loading, ErrorNote, Empty } from '@/components/ui/PageHead';
import { Badge } from '@/components/ui/Badge';
import { money, fdate, label, saveBlob, filenameFrom } from '@/lib/format';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const num = { textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' as const };

export function FinancialReports() {
  const [tab, setTab] = useState<'pl' | 'bs' | 'tb' | 'ledger' | 'aging' | 'payments' | 'apaging' | 'apayments'>('pl');
  return (
    <div className="page-enter">
      <PageHead title="Financial reports" subtitle="Built from posted journals only, in naira. Draft journals are not included." />
      <Tabs tabs={[{ key: 'pl', label: 'Profit & loss' }, { key: 'bs', label: 'Balance sheet' }, { key: 'tb', label: 'Trial balance' }, { key: 'ledger', label: 'Account transactions' }, { key: 'aging', label: 'Receivables aging' }, { key: 'payments', label: 'Customer payments' }, { key: 'apaging', label: 'Payables aging' }, { key: 'apayments', label: 'Supplier payments' }]} value={tab} onChange={(k) => setTab(k as any)} />
      <div style={{ marginTop: 16 }}>{tab === 'pl' && <PL />}{tab === 'bs' && <BS />}{tab === 'tb' && <TB />}{tab === 'ledger' && <AccountLedger />}{tab === 'aging' && <Aging />}{tab === 'payments' && <Payments />}{tab === 'apaging' && <PayablesAging />}{tab === 'apayments' && <SupplierPayments />}</div>
    </div>
  );
}

function useCsv(path: string, params: Record<string, any>) {
  const { showError } = useToast();
  return async () => { try { const r = await api.get(path, { params: { ...params, format: 'csv' }, responseType: 'blob' }); saveBlob(r.data, filenameFrom(r.headers['content-disposition'], 'report.csv')); } catch (e) { showError(apiErrorMessage(e)); } };
}

function Section({ title, rows, total }: { title: string; rows: any[]; total: number }) {
  return (<>
    <tr><td colSpan={2} style={{ fontWeight: 700, paddingTop: 14 }}>{title}</td></tr>
    {rows.map((r) => <tr key={r.accountId}><td style={{ paddingLeft: 24 }}>{r.code} · {r.name}</td><td style={num}>{money(r.amount)}</td></tr>)}
    {!rows.length && <tr><td style={{ paddingLeft: 24 }} className="text-muted">Nothing in this period</td><td style={num}>{money(0)}</td></tr>}
    <tr style={{ fontWeight: 600 }}><td>Total {title.toLowerCase()}</td><td style={num}>{money(total)}</td></tr>
  </>);
}
const Line = ({ text, v, strong }: { text: string; v: number; strong?: boolean }) => <tr style={{ fontWeight: strong ? 800 : 700, background: 'var(--bg-subtle, rgba(127,127,127,.08))' }}><td>{text}</td><td style={num}>{money(v)}</td></tr>;

function PL() {
  const y = new Date().getFullYear(); const [from, setFrom] = useState(`${y}-01-01`); const [to, setTo] = useState(iso(new Date()));
  const { data, loading, error } = useApi<any>('/ledger/reports/profit-loss', { from, to }); const csv = useCsv('/ledger/reports/profit-loss', { from, to });
  return (<>
    <div className="filter-bar"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /><button className="btn btn-ghost" onClick={csv}><Download size={15} /> CSV</button></div>
    <ErrorNote message={error} />
    {loading && !data ? <Loading /> : data && (<div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}><tbody>
      <Section title="Revenue" rows={data.revenue} total={data.totalRevenue} /><Section title="Cost of services" rows={data.costOfSales} total={data.totalCostOfSales} /><Line text="Gross profit" v={data.grossProfit} />
      <Section title="Operating expenses" rows={data.operatingExpenses} total={data.totalOperatingExpenses} /><Line text="Operating profit" v={data.operatingProfit} />
      <Section title="Other income" rows={data.otherIncome} total={data.totalOtherIncome} /><Section title="Other expenses" rows={data.otherExpenses} total={data.totalOtherExpenses} /><Line text="Net profit" v={data.netProfit} strong />
    </tbody></table></div>)}
  </>);
}

function BS() {
  const [asOf, setAsOf] = useState(iso(new Date()));
  const { data, loading, error } = useApi<any>('/ledger/reports/balance-sheet', { asOf }); const csv = useCsv('/ledger/reports/balance-sheet', { asOf });
  return (<>
    <div className="filter-bar"><input className="input" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /><button className="btn btn-ghost" onClick={csv}><Download size={15} /> CSV</button>{data && <Badge tone={data.balanced ? 'success' : 'danger'}>{data.balanced ? 'Balanced' : 'Out of balance'}</Badge>}</div>
    <ErrorNote message={error} />
    {loading && !data ? <Loading /> : data && (<div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}><tbody>
      <Section title="Assets" rows={data.assets} total={data.totalAssets} /><Section title="Liabilities" rows={data.liabilities} total={data.totalLiabilities} />
      <Section title="Equity" rows={[...data.equity, { accountId: 'np', code: '', name: 'Net profit to date', amount: data.netProfitToDate }]} total={data.totalEquity} /><Line text="Total liabilities and equity" v={data.totalLiabilitiesAndEquity} strong />
    </tbody></table></div>)}
  </>);
}

function TB() {
  const [asOf, setAsOf] = useState(iso(new Date()));
  const { data, loading, error } = useApi<any>('/ledger/reports/trial-balance', { asOf }); const csv = useCsv('/ledger/reports/trial-balance', { asOf });
  return (<>
    <div className="filter-bar"><input className="input" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /><button className="btn btn-ghost" onClick={csv}><Download size={15} /> CSV</button>{data && <Badge tone={data.balanced ? 'success' : 'danger'}>{data.balanced ? 'Debits = credits' : 'Does not balance'}</Badge>}</div>
    <ErrorNote message={error} />
    {loading && !data ? <Loading /> : data && (<div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}><thead><tr><th>Code</th><th>Account</th><th>Type</th><th style={num}>Debit</th><th style={num}>Credit</th></tr></thead>
      <tbody>{data.rows.filter((r: any) => r.debit || r.credit).map((r: any) => <tr key={r.accountId}><td>{r.code}</td><td>{r.name}</td><td>{label(r.type)}</td><td style={num}>{r.debit ? money(r.debit) : ''}</td><td style={num}>{r.credit ? money(r.credit) : ''}</td></tr>)}
        <tr style={{ fontWeight: 800 }}><td colSpan={3}>Total</td><td style={num}>{money(data.totalDebit)}</td><td style={num}>{money(data.totalCredit)}</td></tr></tbody></table></div>)}
  </>);
}

function AccountLedger() {
  const y = new Date().getFullYear(); const [from, setFrom] = useState(`${y}-01-01`); const [to, setTo] = useState(iso(new Date())); const [accountId, setAccountId] = useState('');
  const accounts = useApi<any[]>('/ledger/accounts');
  const { data, loading, error } = useApi<any>(accountId ? '/ledger/reports/account-transactions' : null, { accountId, from, to }); const csv = useCsv('/ledger/reports/account-transactions', { accountId, from, to });
  return (<>
    <div className="filter-bar"><select className="input grow" value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">Choose an account…</option>{(accounts.data || []).map((a) => <option key={a._id} value={a._id}>{a.code} · {a.name}</option>)}</select>
      <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />{accountId && <button className="btn btn-ghost" onClick={csv}><Download size={15} /> CSV</button>}</div>
    <ErrorNote message={error} />
    {!accountId ? <Empty title="Pick an account" hint="See every posting with a running balance." /> : loading && !data ? <Loading /> : data && (<div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}>
      <thead><tr><th>Date</th><th>Journal</th><th>Details</th><th style={num}>Debit</th><th style={num}>Credit</th><th style={num}>Balance</th></tr></thead>
      <tbody><tr style={{ fontWeight: 600 }}><td colSpan={5}>Opening balance</td><td style={num}>{money(data.opening)}</td></tr>
        {data.rows.map((r: any, i: number) => <tr key={i}><td>{fdate(r.date)}</td><td>{r.number}</td><td>{r.description || r.memo}{r.partyName ? ` · ${r.partyName}` : ''}</td><td style={num}>{r.debit ? money(r.debit) : ''}</td><td style={num}>{r.credit ? money(r.credit) : ''}</td><td style={num}>{money(r.balance)}</td></tr>)}
        <tr style={{ fontWeight: 800 }}><td colSpan={3}>Closing balance</td><td style={num}>{money(data.totalDebit)}</td><td style={num}>{money(data.totalCredit)}</td><td style={num}>{money(data.closing)}</td></tr></tbody></table></div>)}
  </>);
}

const BUCKET_LABELS: Array<[string, string]> = [['current', 'Current'], ['d1_30', '1–30 days'], ['d31_60', '31–60 days'], ['d61_90', '61–90 days'], ['d90_plus', '90+ days']];
function Aging() {
  const [asOf, setAsOf] = useState(iso(new Date()));
  const { data, loading, error } = useApi<any>('/receivables/aging', { asOf }); const csv = useCsv('/receivables/aging', { asOf });
  return (<>
    <div className="filter-bar"><input className="input" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /><button className="btn btn-ghost" onClick={csv}><Download size={15} /> CSV</button>
      <span className="text-muted grow">What clients owe, grouped by how long past the due date. Amounts in naira.</span></div>
    <ErrorNote message={error} />
    {loading && !data ? <Loading /> : data && (!data.rows.length ? <Empty title="Nothing outstanding" hint="Every approved invoice is paid." /> : (<>
      <div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}>
        <thead><tr><th>Client</th>{BUCKET_LABELS.map(([k, l]) => <th key={k} style={num}>{l}</th>)}<th style={num}>Total</th></tr></thead>
        <tbody>{data.rows.map((r: any) => <tr key={r.clientId}><td><strong>{r.client}</strong></td>{BUCKET_LABELS.map(([k]) => <td key={k} style={num}>{r[k] ? money(r[k]) : ''}</td>)}<td style={num}><strong>{money(r.total)}</strong></td></tr>)}
          <tr style={{ fontWeight: 800 }}><td>Total</td>{BUCKET_LABELS.map(([k]) => <td key={k} style={num}>{money(data.totals[k])}</td>)}<td style={num}>{money(data.totals.total)}</td></tr></tbody></table></div>
      {data.unappliedCredit > 0 && <p className="text-muted" style={{ marginTop: 10 }}>Clients also hold {money(data.unappliedCredit)} in unused credit notes, which reduces what they really owe.</p>}
      <h3 style={{ margin: '20px 0 8px' }}>Invoice detail</h3>
      <div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}><thead><tr><th>Invoice</th><th>Client</th><th>Due</th><th style={num}>Days late</th><th>Bucket</th><th style={num}>Balance</th></tr></thead>
        <tbody>{data.detail.map((d: any) => <tr key={d.invoiceId}><td>{d.invoiceNo}</td><td>{d.client}</td><td>{fdate(d.dueDate)}</td><td style={num}>{d.daysPastDue || ''}</td><td><Badge tone={d.bucket === 'current' ? 'success' : d.bucket === 'd1_30' ? 'gold' : 'danger'}>{BUCKET_LABELS.find(([k]) => k === d.bucket)?.[1]}</Badge></td><td style={num}>{money(d.balanceNgn)}</td></tr>)}</tbody></table></div>
    </>))}
  </>);
}

function Payments() {
  const y = new Date().getFullYear(); const [from, setFrom] = useState(`${y}-01-01`); const [to, setTo] = useState(iso(new Date()));
  const { data, loading, error } = useApi<any[]>('/receivables/payments', { from, to });
  return (<>
    <div className="filter-bar"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /><span className="text-muted grow">Every payment recorded against an invoice.</span></div>
    <ErrorNote message={error} />
    {loading && !data ? <Loading /> : !data?.length ? <Empty title="No payments in this period" /> : (<div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}>
      <thead><tr><th>Date</th><th>Invoice</th><th>Client</th><th>Method</th><th>Reference</th><th style={num}>WHT withheld</th><th style={num}>Amount</th></tr></thead>
      <tbody>{data.map((p, i) => <tr key={i}><td>{fdate(p.paidOn)}</td><td>{p.invoiceNo}</td><td>{p.client}</td><td>{label(p.method)}</td><td>{p.reference || '—'}</td><td style={num}>{p.whtDeducted ? money(p.whtDeducted, p.currency) : ''}</td><td style={num}>{money(p.amount, p.currency)}</td></tr>)}</tbody></table></div>)}
  </>);
}

function PayablesAging() {
  const [asOf, setAsOf] = useState(iso(new Date()));
  const { data, loading, error } = useApi<any>('/payables/aging', { asOf }); const csv = useCsv('/payables/aging', { asOf });
  return (<>
    <div className="filter-bar"><input className="input" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /><button className="btn btn-ghost" onClick={csv}><Download size={15} /> CSV</button>
      <span className="text-muted grow">What you owe suppliers, grouped by how long past the due date. Amounts in naira.</span></div>
    <ErrorNote message={error} />
    {loading && !data ? <Loading /> : data && (!data.rows.length ? <Empty title="Nothing owed" hint="Every approved bill is paid." /> : (<>
      <div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}>
        <thead><tr><th>Supplier</th>{BUCKET_LABELS.map(([k, l]) => <th key={k} style={num}>{l}</th>)}<th style={num}>Total</th></tr></thead>
        <tbody>{data.rows.map((r: any) => <tr key={r.vendorId}><td><strong>{r.vendor}</strong></td>{BUCKET_LABELS.map(([k]) => <td key={k} style={num}>{r[k] ? money(r[k]) : ''}</td>)}<td style={num}><strong>{money(r.total)}</strong></td></tr>)}
          <tr style={{ fontWeight: 800 }}><td>Total</td>{BUCKET_LABELS.map(([k]) => <td key={k} style={num}>{money(data.totals[k])}</td>)}<td style={num}>{money(data.totals.total)}</td></tr></tbody></table></div>
      {data.unappliedCredit > 0 && <p className="text-muted" style={{ marginTop: 10 }}>Suppliers also owe you {money(data.unappliedCredit)} in unused vendor credits.</p>}
      <h3 style={{ margin: '20px 0 8px' }}>Bill detail</h3>
      <div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}><thead><tr><th>Bill</th><th>Supplier</th><th>Due</th><th style={num}>Days late</th><th>Bucket</th><th style={num}>Balance</th></tr></thead>
        <tbody>{data.detail.map((d: any) => <tr key={d.billId}><td>{d.billNo}{d.vendorBillNo ? ` · ${d.vendorBillNo}` : ''}</td><td>{d.vendor}</td><td>{fdate(d.dueDate)}</td><td style={num}>{d.daysPastDue || ''}</td><td><Badge tone={d.bucket === 'current' ? 'success' : d.bucket === 'd1_30' ? 'gold' : 'danger'}>{BUCKET_LABELS.find(([k]) => k === d.bucket)?.[1]}</Badge></td><td style={num}>{money(d.balanceNgn)}</td></tr>)}</tbody></table></div>
    </>))}
  </>);
}

function SupplierPayments() {
  const y = new Date().getFullYear(); const [from, setFrom] = useState(`${y}-01-01`); const [to, setTo] = useState(iso(new Date()));
  const { data, loading, error } = useApi<any[]>('/payables/payments', { from, to });
  return (<>
    <div className="filter-bar"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /><span className="text-muted grow">Every payment recorded against a supplier bill.</span></div>
    <ErrorNote message={error} />
    {loading && !data ? <Loading /> : !data?.length ? <Empty title="No payments in this period" /> : (<div className="table-wrap"><table className="data-table" style={{ cursor: 'default' }}>
      <thead><tr><th>Date</th><th>Bill</th><th>Supplier</th><th>Method</th><th>Reference</th><th style={num}>WHT withheld</th><th style={num}>Settled</th></tr></thead>
      <tbody>{data.map((p, i) => <tr key={i}><td>{fdate(p.paidOn)}</td><td>{p.billNo}</td><td>{p.vendor}</td><td>{label(p.method)}</td><td>{p.reference || '—'}</td><td style={num}>{p.whtDeducted ? money(p.whtDeducted, p.currency) : ''}</td><td style={num}>{money(p.amount, p.currency)}</td></tr>)}</tbody></table></div>)}
  </>);
}
