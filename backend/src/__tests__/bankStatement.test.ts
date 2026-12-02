import { parseCsv, parseAmount, parseDate, detectMapping, parseStatement, fingerprints } from '../services/bankStatement.service';

describe('bank statement parsing', () => {
  it('reads quoted commas and escaped quotes', () => {
    expect(parseCsv('a,b\n"x, y","he said ""hi"""\n')).toEqual([['a', 'b'], ['x, y', 'he said "hi"']]);
  });
  it('handles semicolon files and CRLF', () => {
    expect(parseCsv('a;b\r\n1;2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('parses amounts with symbols, separators, brackets and DR/CR', () => {
    expect(parseAmount('₦1,250,000.50')).toBe(1250000.5);
    expect(parseAmount('(500.00)')).toBe(-500);
    expect(parseAmount('-12.3')).toBe(-12.3);
    expect(parseAmount('900 DR')).toBe(-900);
    expect(parseAmount('900 CR')).toBe(900);
    expect(parseAmount('abc')).toBeNull();
    expect(parseAmount('')).toBeNull();
  });
  it('reads day-first dates by default, and month-first on request', () => {
    expect(parseDate('03/04/2026')!.toISOString().slice(0, 10)).toBe('2026-04-03');
    expect(parseDate('03/04/2026', 'mdy')!.toISOString().slice(0, 10)).toBe('2026-03-04');
    expect(parseDate('2026-11-30')!.toISOString().slice(0, 10)).toBe('2026-11-30');
    expect(parseDate('5-Dec-2026')!.toISOString().slice(0, 10)).toBe('2026-12-05');
    expect(parseDate('31/02/2026')).toBeNull();
    expect(parseDate('nonsense')).toBeNull();
  });
  it('detects columns from typical Nigerian bank headers', () => {
    const m = detectMapping(['Transaction Date', 'Narration', 'Debit', 'Credit', 'Balance', 'Reference']);
    expect(m).toMatchObject({ date: 0, description: 1, debit: 2, credit: 3, balance: 4, reference: 5 });
  });
  it('turns debit and credit columns into one signed amount and reports bad lines', () => {
    const csv = 'Date,Narration,Debit,Credit\n01/12/2026,POS purchase,"2,500.00",\n02/12/2026,Transfer from client,,100000\nbad,Oops,1,\n03/12/2026,Nothing,,\n';
    const r = parseStatement(csv);
    expect(r.rows.map((x) => x.amount)).toEqual([-2500, 100000]);
    expect(r.errors.map((e) => e.line)).toEqual([4, 5]);
  });
  it('asks for a date column when it cannot find one', () => {
    expect(parseStatement('foo,bar\n1,2').errors[0].error).toMatch(/date column/);
  });
  it('keeps identical lines apart but is stable across re-imports', () => {
    const rows = parseStatement('Date,Narration,Amount\n01/12/2026,Card,-100\n01/12/2026,Card,-100\n').rows;
    const a = fingerprints('b1', rows); const b = fingerprints('b1', rows);
    expect(a[0]).not.toBe(a[1]); expect(a).toEqual(b); expect(fingerprints('b2', rows)[0]).not.toBe(a[0]);
  });
});
