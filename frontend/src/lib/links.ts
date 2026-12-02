/** Recognises the kind of web address a link points to, so it can be labelled and given an icon. */
export interface LinkKind { key: string; label: string }

const RULES: Array<[RegExp, LinkKind]> = [
  [/^docs\.google\.com\/document/i, { key: 'doc', label: 'Google Doc' }],
  [/^docs\.google\.com\/spreadsheets/i, { key: 'sheet', label: 'Google Sheet' }],
  [/^docs\.google\.com\/presentation/i, { key: 'slides', label: 'Google Slides' }],
  [/^docs\.google\.com\/forms|^forms\.gle/i, { key: 'form', label: 'Google Form' }],
  [/^drive\.google\.com|^docs\.google\.com\/drawings|^drive\.usercontent\.google\.com/i, { key: 'drive', label: 'Google Drive' }],
  [/^meet\.google\.com/i, { key: 'meeting', label: 'Google Meet' }],
  [/^calendar\.google\.com/i, { key: 'calendar', label: 'Google Calendar' }],
  [/^mail\.google\.com/i, { key: 'mail', label: 'Gmail' }],
  [/(^|\.)google\.com$/i, { key: 'web', label: 'Google' }],
  [/(^|\.)sharepoint\.com$|(^|\.)onedrive\.live\.com$|^1drv\.ms$/i, { key: 'drive', label: 'SharePoint / OneDrive' }],
  [/(^|\.)office\.com$|(^|\.)office365\.com$/i, { key: 'doc', label: 'Microsoft 365' }],
  [/^teams\.microsoft\.com|^teams\.live\.com/i, { key: 'meeting', label: 'Microsoft Teams' }],
  [/(^|\.)zoom\.us$/i, { key: 'meeting', label: 'Zoom' }],
  [/(^|\.)figma\.com$/i, { key: 'design', label: 'Figma' }],
  [/(^|\.)github\.com$/i, { key: 'code', label: 'GitHub' }],
  [/(^|\.)gitlab\.com$/i, { key: 'code', label: 'GitLab' }],
  [/(^|\.)atlassian\.net$/i, { key: 'web', label: 'Jira / Confluence' }],
  [/(^|\.)notion\.(so|site)$/i, { key: 'doc', label: 'Notion' }],
  [/(^|\.)slack\.com$/i, { key: 'web', label: 'Slack' }],
  [/(^|\.)dropbox\.com$/i, { key: 'drive', label: 'Dropbox' }],
  [/(^|\.)loom\.com$/i, { key: 'video', label: 'Loom' }],
  [/(^|\.)youtube\.com$|^youtu\.be$/i, { key: 'video', label: 'YouTube' }],
  [/(^|\.)linkedin\.com$/i, { key: 'web', label: 'LinkedIn' }],
  [/(^|\.)canva\.com$/i, { key: 'design', label: 'Canva' }],
  [/(^|\.)trello\.com$/i, { key: 'web', label: 'Trello' }],
];

export function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./i, ''); } catch { return ''; }
}

export function linkKind(url: string): LinkKind {
  if (/^mailto:/i.test(url)) return { key: 'mail', label: 'Email' };
  if (/^tel:/i.test(url)) return { key: 'phone', label: 'Phone' };
  let host = ''; let path = '';
  try { const u = new URL(url); host = u.hostname.replace(/^www\./i, ''); path = u.pathname; } catch { return { key: 'web', label: '' }; }
  const hp = host + path;
  for (const [re, kind] of RULES) if (re.test(hp) || re.test(host)) return kind;
  return { key: 'web', label: '' };
}

/** Adds https:// when a person types an address without it. Returns null when it cannot be a web address. */
export function normaliseUrl(input: string): string | null {
  const v = (input || '').trim();
  if (!v || /\s/.test(v)) return null;
  if (/^(https?:\/\/|mailto:|tel:)/i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null; // javascript:, data:, file: ... are never allowed
  if (/^[\w-]+(\.[\w-]+)+(\/.*)?$/i.test(v)) return `https://${v}`;
  return null;
}

/** Good default title for a link that was added without one. */
export function defaultLinkName(url: string): string {
  const k = linkKind(url); const h = hostOf(url);
  if (k.label && k.label !== 'Email' && k.label !== 'Phone') return k.label;
  return h || url.slice(0, 80);
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp)(\?|#|$)/i;
/** True when an address plausibly points at a picture (so it may be shown as an image). */
export function looksLikeImage(url: string): boolean {
  if (!url) return false;
  if (url.startsWith('/api/uploads/media/')) return true;
  if (IMAGE_EXT.test(url)) return true;
  try {
    const h = new URL(url).hostname;
    return /(^|\.)googleusercontent\.com$|(^|\.)gstatic\.com$|(^|\.)githubusercontent\.com$|(^|\.)imgur\.com$|(^|\.)cloudinary\.com$/i.test(h);
  } catch { return false; }
}

/** Splits free text into lines that contain a link: "Budget sheet - https://…" or just "https://…". */
export function parseLinkLines(text: string): Array<{ name: string; url: string }> {
  const out: Array<{ name: string; url: string }> = [];
  for (const raw of (text || '').split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    const m = line.match(/(https?:\/\/[^\s<>"']+|mailto:[^\s<>"']+)/i);
    if (m) {
      const url = m[1].replace(/[.,;:!?)\]]+$/, '');
      const name = line.replace(m[1], '').replace(/^[\s\-–—:|•*·]+|[\s\-–—:|•*·]+$/g, '').slice(0, 200) || defaultLinkName(url);
      out.push({ name, url });
    } else {
      const n = normaliseUrl(line);
      if (n) out.push({ name: defaultLinkName(n), url: n });
    }
  }
  return out;
}
