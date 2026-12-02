import { useState } from 'react';
import { api, apiErrorMessage } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Modal } from '@/components/ui/Modal';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Small "add it here" form for a vendor. The full record (contacts, contracts, documents) lives in Vendors. */
export function QuickVendorModal({ open, onClose, onCreated, initialName = '' }: { open: boolean; onClose: () => void; onCreated: (v: { _id: string; name: string }) => void; initialName?: string }) {
  const { showError, showSuccess } = useToast();
  const [f, setF] = useState({ name: initialName, email: '', phone: '', address: '' }); const [busy, setBusy] = useState(false); const [touched, setTouched] = useState(false);
  const problems: string[] = [];
  if (f.name.trim().length < 2) problems.push('Vendor name is required.');
  if (f.email && !EMAIL.test(f.email.trim())) problems.push('Enter a valid e-mail address.');
  if (!f.email.trim() && !f.phone.trim()) problems.push('Add an e-mail or a phone number so the vendor can be reached.');
  async function save() {
    setTouched(true); if (problems.length) return; setBusy(true);
    try { const r = await api.post('/lookups/vendors', { name: f.name.trim(), email: f.email.trim(), phone: f.phone.trim(), address: f.address.trim() }); showSuccess('Vendor added.'); onCreated(r.data.data); onClose(); }
    catch (e: any) { const ex = e?.response?.data?.existing; if (e?.response?.status === 409 && ex) { showSuccess(`${ex.name} already exists, so I selected it.`); onCreated(ex); onClose(); } else showError(apiErrorMessage(e)); }
    finally { setBusy(false); }
  }
  return (
    <Modal open={open} onClose={onClose} title="Add a vendor" footer={<><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? 'Adding…' : 'Add vendor'}</button></>}>
      <div className="form-grid">
        <div className="field full"><label htmlFor="qv-name">Vendor name *</label><input id="qv-name" className="input" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="qv-email">E-mail</label><input id="qv-email" className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
        <div className="field"><label htmlFor="qv-phone">Phone</label><input id="qv-phone" className="input" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        <div className="field full"><label htmlFor="qv-addr">Address</label><input id="qv-addr" className="input" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></div>
      </div>
      <p className="text-muted" style={{ marginTop: 8 }}>You can add contacts, contracts and documents later under Vendors.</p>
      {touched && problems.length > 0 && <div className="callout danger" role="alert" style={{ marginTop: 10 }}><ul style={{ margin: 0, paddingLeft: 18 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
    </Modal>
  );
}

export function QuickClientModal({ open, onClose, onCreated, initialName = '' }: { open: boolean; onClose: () => void; onCreated: (c: { _id: string; name: string }) => void; initialName?: string }) {
  const { showError, showSuccess } = useToast();
  const [f, setF] = useState({ name: initialName, email: '', phone: '', address: '', state: '', country: 'Nigeria' }); const [busy, setBusy] = useState(false); const [touched, setTouched] = useState(false);
  const problems: string[] = [];
  if (f.name.trim().length < 2) problems.push('Client name is required.');
  if (!EMAIL.test(f.email.trim())) problems.push('Enter a valid e-mail address.');
  if (f.phone.replace(/\D/g, '').length < 5) problems.push('Enter a phone number.');
  for (const [k, l] of [['address', 'Office address'], ['state', 'State'], ['country', 'Country']] as const) if (!f[k].trim()) problems.push(`${l} is required.`);
  async function save() {
    setTouched(true); if (problems.length) return; setBusy(true);
    try { const r = await api.post('/lookups/clients', { ...f, name: f.name.trim(), email: f.email.trim() }); showSuccess('Client added.'); onCreated(r.data.data); onClose(); }
    catch (e: any) { const ex = e?.response?.data?.existing; if (e?.response?.status === 409 && ex) { showSuccess(`${ex.name} already exists, so I selected it.`); onCreated(ex); onClose(); } else showError(apiErrorMessage(e)); }
    finally { setBusy(false); }
  }
  const bind = (k: keyof typeof f) => ({ value: f[k], onChange: (e: any) => setF({ ...f, [k]: e.target.value }) });
  return (
    <Modal open={open} onClose={onClose} title="Add a client" footer={<><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? 'Adding…' : 'Add client'}</button></>}>
      <div className="form-grid">
        <div className="field full"><label htmlFor="qc-name">Organization name *</label><input id="qc-name" className="input" autoFocus {...bind('name')} /></div>
        <div className="field"><label htmlFor="qc-email">E-mail *</label><input id="qc-email" className="input" type="email" {...bind('email')} placeholder="accounts@client.com" /></div>
        <div className="field"><label htmlFor="qc-phone">Phone *</label><input id="qc-phone" className="input" type="tel" {...bind('phone')} placeholder="+234 801 234 5678" /></div>
        <div className="field full"><label htmlFor="qc-addr">Office address *</label><input id="qc-addr" className="input" {...bind('address')} /></div>
        <div className="field"><label htmlFor="qc-state">State *</label><input id="qc-state" className="input" {...bind('state')} placeholder="Lagos" /></div>
        <div className="field"><label htmlFor="qc-country">Country *</label><input id="qc-country" className="input" {...bind('country')} /></div>
      </div>
      <p className="text-muted" style={{ marginTop: 8 }}>Industry, contacts and contracts can be added later under Clients.</p>
      {touched && problems.length > 0 && <div className="callout danger" role="alert" style={{ marginTop: 10 }}><ul style={{ margin: 0, paddingLeft: 18 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
    </Modal>
  );
}
