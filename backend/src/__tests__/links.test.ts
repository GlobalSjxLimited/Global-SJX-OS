import { repairHtml } from '../services/linkRepair.service';
import { isPrivateAddress, parseMeta } from '../services/linkPreview.service';

describe('repairHtml', () => {
  it('turns a Google link pasted as a picture into a link', () => {
    const out = repairHtml('<p><img src="https://docs.google.com/spreadsheets/d/abc/edit" alt="Threat Register"></p>');
    expect(out).toContain('<a href="https://docs.google.com/spreadsheets/d/abc/edit">Threat Register</a>');
    expect(out).not.toContain('<img');
  });
  it('names the link when there is no alt text', () => expect(repairHtml('<img src="https://meet.google.com/abc-defg">')).toContain('>Google Meet</a>'));
  it('keeps real pictures', () => expect(repairHtml('<img src="https://i.imgur.com/x.png" alt="a">')).toContain('<img'));
  it('drops a picture with an unsafe address but keeps its text', () => expect(repairHtml('<img src="javascript:alert(1)" alt="hi">')).toBe('hi'));
  it('makes bare addresses clickable and leaves existing links alone', () => {
    const out = repairHtml('<p>See https://example.com/a. and <a href="https://x.com">https://x.com</a></p>');
    expect(out).toContain('<a href="https://example.com/a">https://example.com/a</a>.');
    expect(out.match(/<a /g)).toHaveLength(2);
  });
  it('is idempotent', () => { const once = repairHtml('<img src="https://docs.google.com/document/d/1"> www.test.org'); expect(repairHtml(once)).toBe(once); });
  it('does not touch text without links', () => expect(repairHtml('<p>Plain</p>')).toBe('<p>Plain</p>'));
});

describe('link preview safety and parsing', () => {
  it('refuses internal addresses', () => { for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.9', '172.16.5.5', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1']) expect(isPrivateAddress(ip)).toBe(true); });
  it('allows public addresses', () => { expect(isPrivateAddress('8.8.8.8')).toBe(false); expect(isPrivateAddress('172.32.0.1')).toBe(false); });
  it('reads Open Graph data and resolves relative pictures', () => {
    const m = parseMeta('<title>Fallback</title><meta property="og:title" content="Hello &amp; welcome"><meta name="description" content="Desc"><meta property="og:image" content="/p.png">', new URL('https://site.com/a/b'));
    expect(m.title).toBe('Hello & welcome'); expect(m.description).toBe('Desc'); expect(m.image).toBe('https://site.com/p.png');
  });
  it('falls back to the title tag', () => expect(parseMeta('<title> Just a title </title>', new URL('https://a.com')).title).toBe('Just a title'));
});
