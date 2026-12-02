import { useEffect, useState } from 'react';
import { Bookmark, Plus, X } from 'lucide-react';
import { api, apiErrorMessage } from '@/lib/api';
import { useToast } from '@/context/ToastContext';

interface View { _id: string; name: string; params: Record<string, string> }

/**
 * Named filters a person can save on a list page and reapply with one click. They are stored on the server, so they follow the person between devices.
 * `current` is the page's filter as plain strings; `onApply` receives a saved filter and should set the page's filter state from it.
 */
export function SavedViews({ page, current, onApply }: { page: 'tasks' | 'risks' | 'goals' | 'projects'; current: Record<string, string>; onApply: (p: Record<string, string>) => void }) {
  const { showError, showSuccess } = useToast();
  const [views, setViews] = useState<View[]>([]);
  const [active, setActive] = useState('');
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const load = () => api.get('/saved-views', { params: { page } }).then((r) => setViews(r.data.data)).catch(() => undefined);
  useEffect(() => { load(); }, [page]);

  const clean = Object.fromEntries(Object.entries(current).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]));
  const same = (v: View) => JSON.stringify(Object.entries(v.params).sort()) === JSON.stringify(Object.entries(clean).sort());

  async function save() {
    if (!name.trim()) return;
    try { await api.post('/saved-views', { page, name: name.trim(), params: clean }); showSuccess('View saved.'); setNaming(false); setName(''); load(); }
    catch (e) { showError(apiErrorMessage(e)); }
  }
  async function remove(v: View) {
    try { await api.delete(`/saved-views/${v._id}`); if (active === v._id) setActive(''); load(); } catch (e) { showError(apiErrorMessage(e)); }
  }
  if (!views.length && !Object.keys(clean).length && !naming) return null;
  return (
    <div className="saved-views" aria-label="Saved views">
      <Bookmark size={14} style={{ opacity: .6 }} />
      {views.map((v) => (
        <span key={v._id} className={`sv-chip ${same(v) ? 'active' : ''}`}>
          <span onClick={() => { setActive(v._id); onApply(v.params); }} title="Apply this saved view">{v.name}</span>
          <X size={12} className="sv-x" aria-label={`Delete view ${v.name}`} onClick={() => remove(v)} />
        </span>
      ))}
      {naming ? (
        <span style={{ display: 'inline-flex', gap: 4 }}>
          <input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setNaming(false); }} placeholder="Name this view" style={{ height: 28, fontSize: 12.5 }} />
          <button className="btn btn-primary btn-sm" onClick={save} disabled={!name.trim()}>Save</button>
          <button className="btn btn-ghost btn-sm" onClick={() => setNaming(false)}>Cancel</button>
        </span>
      ) : Object.keys(clean).length > 0 && !views.some(same) ? (
        <button className="sv-chip" onClick={() => setNaming(true)}><Plus size={12} /> Save this filter</button>
      ) : null}
    </div>
  );
}
