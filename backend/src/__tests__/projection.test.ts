import fs from 'fs';
import path from 'path';

/**
 * Real MongoDB refuses a projection that names both a field and one of its children
 * (select('+bankAccount.accountNumberEnc bankAccount') -> "Path collision"). FerretDB, which the
 * end-to-end tests run on, tolerates it, so this scans the source instead.
 */
function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? (d.name === '__tests__' || d.name === 'node_modules' ? [] : walk(path.join(dir, d.name))) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []));
}
describe('select() projections', () => {
  it('never name a path and one of its children together', () => {
    const bad: string[] = [];
    for (const f of walk(path.join(__dirname, '..'))) {
      const src = fs.readFileSync(f, 'utf8');
      for (const m of src.matchAll(/\.select\((['"`])([^'"`]*)\1\)/g)) {
        const toks = m[2].split(/\s+/).filter(Boolean).map((t) => t.replace(/^[+-]/, ''));
        for (const a of toks) for (const b of toks) if (a !== b && b.startsWith(`${a}.`)) bad.push(`${path.relative(process.cwd(), f)}: ${m[2]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
