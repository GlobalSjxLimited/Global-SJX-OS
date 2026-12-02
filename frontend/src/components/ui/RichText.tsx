import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { Bold, Italic, Underline, List, ListOrdered, Link2, Image as ImageIcon, Heading2, Quote, Eraser, Code } from 'lucide-react';
import { api, apiErrorMessage } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { defaultLinkName, linkKind, looksLikeImage, normaliseUrl } from '@/lib/links';

const API_BASE: string = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';
const API_ORIGIN = API_BASE.replace(/\/api\/?$/, '');

const ALLOWED_TAGS = ['p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'a', 'img', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span', 'div'];
const ALLOWED_ATTR = ['href', 'target', 'rel', 'src', 'alt', 'width', 'height', 'class'];

let hooked = false;
function ensureHooks() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') || '';
      if (!/^(https?:\/\/|mailto:|tel:)/i.test(href)) node.removeAttribute('href'); // javascript:, data: and relative links never become clickable
      else {
        const k = linkKind(href);
        if (k.label) node.setAttribute('data-kind', k.label);
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer nofollow');
      }
    }
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') || '';
      if (src.startsWith('/api/uploads/media/')) node.setAttribute('src', API_ORIGIN + src);
      else if (!/^https:\/\//i.test(src)) node.removeAttribute('src');
      node.setAttribute('loading', 'lazy');
    }
  });
}

const URL_RE = /(https?:\/\/[^\s<>"']+|\bwww\.[^\s<>"']+\.[^\s<>"']+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gi;

/**
 * Makes saved content friendlier before it is sanitised:
 *  - an "image" whose address is really a web page (a Google Doc, a Drive file...) becomes a link, so it no longer shows as a broken picture;
 *  - an image with no usable address is replaced by its description;
 *  - plain web addresses and e-mail addresses in the text become clickable.
 */
export function enhanceHtml(html: string): string {
  if (typeof DOMParser === 'undefined' || !html) return html;
  const doc = new DOMParser().parseFromString(`<div id="r">${html}</div>`, 'text/html');
  const root = doc.getElementById('r');
  if (!root) return html;
  root.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') || '';
    const alt = (img.getAttribute('alt') || img.getAttribute('title') || '').trim();
    const insideLink = !!img.closest('a');
    if (/^https:\/\//i.test(src) && !looksLikeImage(src)) {
      if (insideLink) img.replaceWith(doc.createTextNode(alt || defaultLinkName(src)));
      else { const a = doc.createElement('a'); a.setAttribute('href', src); a.textContent = alt || defaultLinkName(src); img.replaceWith(a); a.after(doc.createTextNode(' ')); }
    } else if (!/^https:\/\//i.test(src) && !src.startsWith('/api/uploads/media/')) {
      img.replaceWith(doc.createTextNode(alt));
    }
  });
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = (n as Text).parentElement;
    if (parent && !parent.closest('a, code, pre')) texts.push(n as Text);
  }
  for (const t of texts) {
    const value = t.nodeValue || '';
    URL_RE.lastIndex = 0;
    if (!URL_RE.test(value)) continue;
    URL_RE.lastIndex = 0;
    const frag = doc.createDocumentFragment();
    let last = 0; let m: RegExpExecArray | null;
    while ((m = URL_RE.exec(value))) {
      let raw = m[0]; const start = m.index;
      const trimmed = raw.replace(/[.,;:!?)\]}'"]+$/, '');
      raw = trimmed;
      const href = raw.includes('@') && !/^https?:/i.test(raw) ? `mailto:${raw}` : /^www\./i.test(raw) ? `https://${raw}` : raw;
      if (start > last) frag.appendChild(doc.createTextNode(value.slice(last, start)));
      const a = doc.createElement('a'); a.setAttribute('href', href); a.textContent = raw; frag.appendChild(a);
      last = start + raw.length; URL_RE.lastIndex = last;
    }
    if (last < value.length) frag.appendChild(doc.createTextNode(value.slice(last)));
    t.replaceWith(frag);
  }
  return root.innerHTML;
}

/** Sanitises HTML for display. Legacy plain-text values (no tags) keep their line breaks. */
export function toSafeHtml(content: string | undefined | null): string {
  ensureHooks();
  const raw = content || '';
  const looksLikeHtml = /<[a-z][\s\S]*>/i.test(raw);
  const html = looksLikeHtml
    ? raw
    : raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/@\[([^\]]+)\]\([a-f0-9]{24}\)/g, '<strong>@$1</strong>')
        .replace(/\n/g, '<br/>');
  return DOMPurify.sanitize(enhanceHtml(html), { ALLOWED_TAGS, ALLOWED_ATTR, ALLOW_DATA_ATTR: false });
}

export function RichTextRenderer({ content, className = '' }: { content?: string | null; className?: string }) {
  const html = useMemo(() => toSafeHtml(content), [content]);
  return <div className={`rich-content ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

interface EditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: number;
  compact?: boolean;
}

/**
 * Lightweight WYSIWYG editor: bold / italic / underline, headings, bullet and
 * numbered lists, quotes, code, links and images (uploaded or by URL).
 * Output is sanitised on the server again before it is stored.
 */
export function RichTextEditor({ value, onChange, placeholder = 'Write here…', minHeight = 140, compact = false }: EditorProps) {
  const ref = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { showError } = useToast();
  const [uploading, setUploading] = useState(false);
  const lastEmitted = useRef<string>('');
  const [dlg, setDlg] = useState<null | { text: string; url: string; range: Range | null; note?: string }>(null);

  // Only push external changes into the DOM (avoids caret jumps while typing).
  useEffect(() => {
    if (!ref.current) return;
    if (value !== lastEmitted.current && value !== ref.current.innerHTML) {
      ref.current.innerHTML = /<[a-z][\s\S]*>/i.test(value || '') ? toSafeHtml(value) : toSafeHtml(value);
    }
  }, [value]);

  function emit() {
    if (!ref.current) return;
    const html = ref.current.innerHTML === '<br>' ? '' : ref.current.innerHTML;
    lastEmitted.current = html;
    onChange(html);
  }

  function exec(cmd: string, arg?: string) {
    ref.current?.focus();
    document.execCommand(cmd, false, arg);
    emit();
  }

  function savedRange(): Range | null {
    const sel = window.getSelection();
    return sel && sel.rangeCount && ref.current?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
  }

  function addLink(prefillUrl = '', note?: string) {
    const sel = window.getSelection();
    const picked = sel && ref.current?.contains(sel.anchorNode) ? sel.toString() : '';
    setDlg({ text: picked, url: prefillUrl, range: savedRange(), note });
  }

  function applyLink() {
    if (!dlg) return;
    const url = normaliseUrl(dlg.url);
    if (!url) { showError('Type a web address such as https://docs.google.com/… (no spaces).'); return; }
    ref.current?.focus();
    const sel = window.getSelection();
    if (dlg.range && sel) { sel.removeAllRanges(); sel.addRange(dlg.range); }
    const label = dlg.text.trim();
    if (label && sel && sel.toString() === label) exec('createLink', url);
    else {
      const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      exec('insertHTML', `<a href="${esc(url)}">${esc(label || defaultLinkName(url))}</a>&nbsp;`);
    }
    setDlg(null);
  }

  function addImageByUrl() {
    const url = window.prompt('Picture address (https://…) — to add a Google Doc, Drive file or web page use the Link button instead');
    if (!url) return;
    if (!/^https:\/\//i.test(url)) {
      showError('Picture addresses must start with https://');
      return;
    }
    if (!looksLikeImage(url)) { addLink(url, 'That address is a web page, not a picture, so it is added as a link instead.'); return; }
    exec('insertImage', url);
  }

  async function uploadImage(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return showError('Only PNG, JPEG or WebP images are allowed.');
    if (file.size > 5 * 1024 * 1024) return showError('Images must be 5 MB or smaller.');
    setUploading(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const res = await api.post('/uploads/media', body, { headers: { 'Content-Type': 'multipart/form-data' } });
      exec('insertImage', API_ORIGIN + res.data.data.url);
    } catch (err) {
      showError(apiErrorMessage(err));
    } finally {
      setUploading(false);
    }
  }

  const tools: Array<{ icon: React.ReactNode; title: string; run: () => void }> = [
    { icon: <Bold size={14} />, title: 'Bold', run: () => exec('bold') },
    { icon: <Italic size={14} />, title: 'Italic', run: () => exec('italic') },
    { icon: <Underline size={14} />, title: 'Underline', run: () => exec('underline') },
    { icon: <Heading2 size={14} />, title: 'Heading', run: () => exec('formatBlock', 'h3') },
    { icon: <List size={14} />, title: 'Bulleted list', run: () => exec('insertUnorderedList') },
    { icon: <ListOrdered size={14} />, title: 'Numbered list', run: () => exec('insertOrderedList') },
    { icon: <Quote size={14} />, title: 'Quote', run: () => exec('formatBlock', 'blockquote') },
    { icon: <Code size={14} />, title: 'Code', run: () => exec('formatBlock', 'pre') },
    { icon: <Link2 size={14} />, title: 'Add a link (Google Docs, Drive, any web address)', run: () => addLink() },
    { icon: <ImageIcon size={14} />, title: 'Image (upload)', run: () => fileRef.current?.click() },
    { icon: <Eraser size={14} />, title: 'Clear formatting', run: () => { exec('removeFormat'); exec('formatBlock', 'p'); } },
  ];

  return (
    <div className="rte">
      <div className="rte-toolbar" role="toolbar" aria-label="Formatting">
        {tools.map((t) => (
          <button key={t.title} type="button" className="rte-btn" title={t.title} aria-label={t.title} onMouseDown={(e) => e.preventDefault()} onClick={t.run}>
            {t.icon}
          </button>
        ))}
        <button type="button" className="rte-btn rte-text" onMouseDown={(e) => e.preventDefault()} onClick={addImageByUrl} title="Picture from a web address">
          Img URL
        </button>
        {uploading && <span style={{ fontSize: 11.5, color: 'var(--muted)', marginLeft: 6 }}>Uploading…</span>}
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadImage(f); e.target.value = ''; }} />
      </div>
      {dlg && (
        <div className="rte-linkbox" role="dialog" aria-label="Add a link">
          {dlg.note && <div className="text-muted" style={{ fontSize: 12, flexBasis: '100%' }}>{dlg.note}</div>}
          <input className="input" autoFocus placeholder="Web address, e.g. https://docs.google.com/…" value={dlg.url} onChange={(e) => setDlg({ ...dlg, url: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } if (e.key === 'Escape') setDlg(null); }} />
          <input className="input" placeholder="Text to show (optional)" value={dlg.text} onChange={(e) => setDlg({ ...dlg, text: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } if (e.key === 'Escape') setDlg(null); }} />
          <button type="button" className="btn btn-primary btn-sm" onClick={applyLink}>Add link</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDlg(null)}>Cancel</button>
        </div>
      )}
      <div
        ref={ref}
        className="rte-area rich-content"
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder}
        style={{ minHeight: compact ? 70 : minHeight }}
        onInput={emit}
        onBlur={emit}
        onPaste={(e) => {
          // Paste as plain text to avoid importing foreign styles/markup.
          e.preventDefault();
          const text = e.clipboardData.getData('text/plain');
          document.execCommand('insertText', false, text);
        }}
      />
    </div>
  );
}
