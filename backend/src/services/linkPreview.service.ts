import dns from 'dns/promises';
import net from 'net';

export interface LinkPreview { url: string; title?: string; description?: string; image?: string; siteName?: string; ok: boolean; reason?: string }

const CACHE = new Map<string, { at: number; v: LinkPreview }>();
const TTL = 6 * 3600 * 1000;
const MAX_BYTES = 256 * 1024;

/** Sites that put a sign-in page in front of every link: a preview would only say "Sign in". */
const PRIVATE_HOSTS = [/(^|\.)docs\.google\.com$/, /(^|\.)drive\.google\.com$/, /(^|\.)mail\.google\.com$/, /(^|\.)calendar\.google\.com$/, /(^|\.)meet\.google\.com$/, /(^|\.)sharepoint\.com$/, /(^|\.)onedrive\.live\.com$/, /(^|\.)office\.com$/, /(^|\.)teams\.microsoft\.com$/, /(^|\.)slack\.com$/, /(^|\.)atlassian\.net$/, /(^|\.)notion\.so$/, /(^|\.)figma\.com$/, /(^|\.)linkedin\.com$/];

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x.startsWith('::ffff:')) return isPrivateAddress(x.slice(7));
    return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe8') || x.startsWith('fe9') || x.startsWith('fea') || x.startsWith('feb');
  }
  return true;
}

async function assertPublic(u: URL) {
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Only web links can be previewed');
  if (u.username || u.password) throw new Error('Links with a password in them are not previewed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('Internal addresses are not previewed');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error('Internal addresses are not previewed');
}

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ').trim();

export function parseMeta(html: string, base: URL): Omit<LinkPreview, 'url' | 'ok'> {
  const meta: Record<string, string | undefined> = {};
  for (const m of html.matchAll(/<meta\s+[^>]*>/gi)) {
    const tag = m[0];
    const key = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    const val = /content\s*=\s*"([^"]*)"|content\s*=\s*'([^']*)'/i.exec(tag);
    if (key && val && !meta[key]) meta[key] = decode(val[1] ?? val[2] ?? '');
  }
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  let image: string | undefined = meta["og:image"] || meta["twitter:image"];
  if (image) { try { const iu = new URL(image, base); image = ['http:', 'https:'].includes(iu.protocol) ? iu.toString() : undefined; } catch { image = undefined; } }
  const title = (meta['og:title'] || meta['twitter:title'] || (titleTag ? decode(titleTag) : '')).slice(0, 200);
  return { title: title || undefined, description: (meta['og:description'] || meta['description'] || meta['twitter:description'] || '').slice(0, 300) || undefined, image, siteName: (meta['og:site_name'] || '').slice(0, 80) || undefined };
}

export async function previewLink(raw: string): Promise<LinkPreview> {
  let u: URL;
  try { u = new URL(raw); } catch { return { url: raw, ok: false, reason: 'Not a valid web address' }; }
  const key = u.toString();
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.v;
  const done = (v: LinkPreview) => { if (CACHE.size > 500) CACHE.delete(CACHE.keys().next().value as string); CACHE.set(key, { at: Date.now(), v }); return v; };
  if (PRIVATE_HOSTS.some((r) => r.test(u.hostname.toLowerCase()))) return done({ url: key, ok: false, reason: 'This site needs a sign-in, so no preview is available' });
  try {
    let cur = u;
    for (let hop = 0; hop < 4; hop++) {
      await assertPublic(cur);
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 5000);
      let r: Response;
      try { r = await fetch(cur, { redirect: 'manual', signal: ctl.signal, headers: { 'User-Agent': 'GlobalSJX-OS-LinkPreview/1.0', Accept: 'text/html,application/xhtml+xml' } }); } finally { clearTimeout(timer); }
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { cur = new URL(r.headers.get('location')!, cur); continue; }
      if (!r.ok) return done({ url: key, ok: false, reason: `The site answered ${r.status}` });
      if (!/text\/html|application\/xhtml/i.test(r.headers.get('content-type') || '')) return done({ url: key, ok: false, reason: 'Not a web page' });
      const reader = r.body?.getReader(); let got = 0; const chunks: Buffer[] = [];
      if (reader) { for (;;) { const { done: end, value } = await reader.read(); if (end || !value) break; chunks.push(Buffer.from(value)); got += value.length; if (got >= MAX_BYTES) { await reader.cancel(); break; } } }
      const html = Buffer.concat(chunks).toString('utf8');
      const m = parseMeta(html, cur);
      if (!m.title && !m.description) return done({ url: key, ok: false, reason: 'The page has no title or description' });
      return done({ url: key, ok: true, ...m });
    }
    return done({ url: key, ok: false, reason: 'Too many redirects' });
  } catch (e: any) {
    return done({ url: key, ok: false, reason: e?.name === 'AbortError' ? 'The site took too long to answer' : e?.message || 'Could not reach the site' });
  }
}
