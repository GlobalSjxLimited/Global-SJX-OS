/**
 * Repairs stored rich text where a link was pasted as a picture (<img src="https://docs.google.com/…">).
 * The screen already repairs this on display; this rewrites what is STORED. Pure functions, no database here.
 */
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp)(\?|#|$)/i;
const IMAGE_HOST = /(^|\.)(googleusercontent\.com|gstatic\.com|githubusercontent\.com|imgur\.com|cloudinary\.com)$/i;

export function looksLikeImage(url: string): boolean {
  if (!url) return false;
  if (url.startsWith('/api/uploads/media/') || url.startsWith('data:image/')) return true;
  if (IMAGE_EXT.test(url)) return true;
  try { return IMAGE_HOST.test(new URL(url).hostname); } catch { return false; }
}

const NAMES: Array<[RegExp, string]> = [
  [/docs\.google\.com\/document/, 'Google Doc'], [/docs\.google\.com\/spreadsheets/, 'Google Sheet'], [/docs\.google\.com\/presentation/, 'Google Slides'], [/docs\.google\.com\/forms|forms\.gle/, 'Google Form'],
  [/drive\.google\.com/, 'Google Drive'], [/meet\.google\.com/, 'Google Meet'], [/sharepoint\.com|onedrive/, 'SharePoint file'], [/teams\.microsoft\.com/, 'Teams'], [/zoom\.us/, 'Zoom'], [/figma\.com/, 'Figma'], [/github\.com/, 'GitHub'], [/notion\.so/, 'Notion'],
];
const nameFor = (url: string) => { for (const [r, n] of NAMES) if (r.test(url)) return n; try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url.slice(0, 60); } };
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).find((x) => x !== undefined);
const unesc = (s: string) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const safeHttp = (u: string) => /^https?:\/\//i.test(u.trim());

const URL_RE = /(https?:\/\/[^\s<>"']+|\bwww\.[^\s<>"']+\.[^\s<>"']+)/gi;

export function repairHtml(html: string): string {
  if (!html || (!/<img/i.test(html) && !/(https?:\/\/|www\.)/i.test(html))) return html;
  let out = html;
  // an <img> inside an <a>: keep the link, show its text
  out = out.replace(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi, (m, open, inner) => {
    if (!/<img/i.test(inner)) return m;
    const href = unesc(attr(open, 'href') || '');
    const text = inner.replace(/<img\b[^>]*>/gi, (im: string) => { const src = unesc(attr(im, 'src') || ''); return looksLikeImage(src) ? im : esc(unesc(attr(im, 'alt') || '') || nameFor(href || src)); });
    return `${open}${text}</a>`;
  });
  // a lone <img> whose address is a web page: becomes a link
  out = out.replace(/<img\b[^>]*>/gi, (im) => {
    const src = unesc(attr(im, 'src') || '').trim(); const alt = unesc(attr(im, 'alt') || '').trim();
    if (!src) return alt ? esc(alt) : '';
    if (looksLikeImage(src)) return im;
    if (!safeHttp(src)) return alt ? esc(alt) : '';
    return `<a href="${esc(src)}">${esc(alt || nameFor(src))}</a> `;
  });
  // bare addresses in text (outside tags, anchors, code and pre) become links
  let skip = 0;
  out = out.split(/(<[^>]+>)/).map((part) => {
    if (part.startsWith('<')) {
      if (/^<(a|code|pre)\b/i.test(part)) skip++; else if (/^<\/(a|code|pre)>/i.test(part)) skip = Math.max(0, skip - 1);
      return part;
    }
    if (skip || !part) return part;
    return part.replace(URL_RE, (raw) => {
      const clean = raw.replace(/[.,;:!?)\]}'"]+$/, ''); const tail = raw.slice(clean.length);
      return `<a href="${/^www\./i.test(clean) ? 'https://' : ''}${esc(clean)}">${clean}</a>${tail}`;
    });
  }).join('');
  return out;
}
