import { useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Calendar, ExternalLink, FileText, FolderOpen, Globe, Github, Link2, Mail, Presentation, Table, Trash2, Video, Phone, Copy, Check } from 'lucide-react';
import { api, apiErrorMessage } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { defaultLinkName, hostOf, linkKind, normaliseUrl, parseLinkLines } from '@/lib/links';
import { fdatetime } from '@/lib/format';

const ICONS: Record<string, LucideIcon> = {
  doc: FileText, sheet: Table, slides: Presentation, form: FileText, drive: FolderOpen, meeting: Video, calendar: Calendar, mail: Mail, phone: Phone, code: Github, design: Presentation, video: Video, web: Globe,
};

export function LinkIcon({ url, size = 16 }: { url: string; size?: number }) {
  const Icon = ICONS[linkKind(url).key] || Link2;
  return <Icon size={size} />;
}

/** One clickable link: icon, title, kind label and where it goes. Always opens in a new tab. */
export function LinkRow({ name, url, meta, onRemove }: { name: string; url: string; meta?: string; onRemove?: () => void }) {
  const [copied, setCopied] = useState(false);
  const kind = linkKind(url);
  return (
    <div className="doc-row">
      <div className="doc-name">
        <LinkIcon url={url} />
        <div style={{ minWidth: 0 }}>
          <a href={url} target="_blank" rel="noopener noreferrer nofollow" title={url} style={{ fontWeight: 600, color: 'var(--accent)' }}>{name || defaultLinkName(url)} <ExternalLink size={11} style={{ verticalAlign: '-1px' }} /></a>
          <div className="text-muted" style={{ fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {[kind.label, hostOf(url) || url, meta].filter(Boolean).join(' · ')}
          </div>
        </div>
      </div>
      <div className="row-gap" style={{ gap: 4 }}>
        <button type="button" className="icon-btn" aria-label={`Copy link to ${name}`} onClick={() => { navigator.clipboard?.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? <Check size={15} /> : <Copy size={15} />}</button>
        {onRemove && <button type="button" className="icon-btn" aria-label={`Remove ${name}`} onClick={onRemove}><Trash2 size={15} /></button>}
      </div>
    </div>
  );
}

export interface LinkItem { _id: string; name: string; url: string; note?: string; uploadedAt?: string; uploadedById?: { name?: string } | string }

/**
 * Useful links for a task or project — Google Docs, Sheets, Drive, SharePoint, Figma, Jira, any web page.
 * `addUrl` receives { name, url, kind } ; `removeUrl(id)` builds the delete address.
 */
export function LinksPanel({ items, canAdd, canRemove, addUrl, removeUrl, extra, onChanged, emptyText }: {
  items: LinkItem[]; canAdd: boolean; canRemove: boolean; addUrl: string; removeUrl: (id: string) => string; extra?: Record<string, unknown>; onChanged: () => void; emptyText?: string;
}) {
  const { showError, showSuccess } = useToast();
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [bulk, setBulk] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  async function post(list: Array<{ name: string; url: string }>) {
    setBusy(true);
    try {
      for (const l of list) await api.post(addUrl, { name: l.name, url: l.url, kind: 'link', ...(extra || {}) });
      showSuccess(list.length > 1 ? `${list.length} links added.` : 'Link added.'); setUrl(''); setName(''); setText(''); onChanged();
    } catch (err) { showError(apiErrorMessage(err)); } finally { setBusy(false); }
  }
  async function addOne() {
    const u = normaliseUrl(url);
    if (!u || !/^https?:\/\//i.test(u)) { showError('Type a web address such as https://docs.google.com/… (no spaces).'); return; }
    await post([{ name: name.trim() || defaultLinkName(u), url: u }]);
  }
  async function addMany() {
    const list = parseLinkLines(text).filter((l) => /^https?:\/\//i.test(l.url));
    if (!list.length) { showError('No web addresses found. Put one link per line, e.g. “Budget – https://docs.google.com/…”.'); return; }
    await post(list.slice(0, 30));
  }
  async function remove(l: LinkItem) {
    try { await api.delete(removeUrl(l._id)); onChanged(); } catch (err) { showError(apiErrorMessage(err)); }
  }
  const by = (l: LinkItem) => (typeof l.uploadedById === 'object' ? l.uploadedById?.name : undefined);

  return (
    <div>
      {items.length === 0
        ? <p className="text-muted" style={{ fontSize: 13 }}>{emptyText || 'No links yet — add Google Docs, Sheets, Drive folders, SharePoint, Figma or any web page.'}</p>
        : items.map((l) => <LinkRow key={l._id} name={l.name} url={l.url} meta={[by(l), l.uploadedAt ? fdatetime(l.uploadedAt) : null].filter(Boolean).join(' · ') + (l.note ? ` — ${l.note}` : '')} onRemove={canRemove ? () => remove(l) : undefined} />)}
      {canAdd && (
        <div className="stack" style={{ marginTop: 12 }}>
          {!bulk ? (
            <div className="row-gap">
              <input className="input" style={{ flex: '2 1 240px' }} placeholder="Paste a link — https://docs.google.com/…" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addOne(); } }} />
              <input className="input" style={{ flex: '1 1 160px' }} placeholder="Title (optional)" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addOne(); } }} />
              <button type="button" className="btn btn-primary btn-sm" disabled={busy || !url.trim()} onClick={addOne}>Add link</button>
            </div>
          ) : (
            <div className="stack">
              <textarea className="input" rows={4} placeholder={'One link per line. A title in front is optional:\nBudget sheet – https://docs.google.com/spreadsheets/…\nhttps://drive.google.com/drive/folders/…'} value={text} onChange={(e) => setText(e.target.value)} />
              <div className="row-gap"><button type="button" className="btn btn-primary btn-sm" disabled={busy || !text.trim()} onClick={addMany}>Add all links</button></div>
            </div>
          )}
          <button type="button" className="btn btn-ghost btn-sm" style={{ justifySelf: 'start' }} onClick={() => setBulk(!bulk)}>{bulk ? 'Add one link' : 'Add several links at once'}</button>
        </div>
      )}
    </div>
  );
}

const TEXT_URL = /(https?:\/\/[^\s<>"']+|\bwww\.[^\s<>"']+\.[^\s<>"']+)/gi;

/** Plain text in which web addresses are clickable (used for comments and updates). */
export function LinkifiedText({ text }: { text: string }) {
  const out: React.ReactNode[] = []; let last = 0; let m: RegExpExecArray | null; let i = 0;
  TEXT_URL.lastIndex = 0;
  while ((m = TEXT_URL.exec(text || ''))) {
    const raw = m[0].replace(/[.,;:!?)\]}'"]+$/, ''); const start = m.index;
    if (start > last) out.push(text.slice(last, start));
    const href = /^www\./i.test(raw) ? `https://${raw}` : raw;
    out.push(<a key={i++} href={href} target="_blank" rel="noopener noreferrer nofollow" style={{ color: 'var(--accent)', textDecoration: 'underline' }}>{raw}</a>);
    last = start + raw.length; TEXT_URL.lastIndex = last;
  }
  if (last < (text || '').length) out.push(text.slice(last));
  return <>{out}</>;
}

/** Copies the address of the page you are on, so it can be pasted into chat or e-mail. */
export function CopyLinkButton({ path, label = 'Copy link' }: { path?: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn btn-ghost btn-sm" onClick={() => { navigator.clipboard?.writeText(path ? window.location.origin + path : window.location.href); setDone(true); setTimeout(() => setDone(false), 1600); }}>
      {done ? <Check size={14} /> : <Link2 size={14} />} {done ? 'Copied' : label}
    </button>
  );
}
