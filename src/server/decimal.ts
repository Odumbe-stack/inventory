// Fixed-precision integer arithmetic for money (2 decimals -> cents)
// and hardware quantities (3 decimals -> milli-units) to prevent floating-point drift.

export function toCents(val: string | number | null | undefined): number {
  if (val === null || val === undefined || val === '') return 0;
  const str = String(val).trim();
  const neg = str.startsWith('-');
  const clean = neg ? str.slice(1) : str;
  const [whole = '0', frac = ''] = clean.split('.');
  const fracPadded = (frac + '00').slice(0, 2);
  const cents = parseInt(whole || '0', 10) * 100 + parseInt(fracPadded, 10);
  if (Number.isNaN(cents)) return 0;
  return neg ? -cents : cents;
}

export function fromCents(cents: number): string {
  const neg = cents < 0;
  const abs = Math.round(Math.abs(cents));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function toMilli(val: string | number | null | undefined): number {
  if (val === null || val === undefined || val === '') return 0;
  const str = String(val).trim();
  const neg = str.startsWith('-');
  const clean = neg ? str.slice(1) : str;
  const [whole = '0', frac = ''] = clean.split('.');
  const fracPadded = (frac + '000').slice(0, 3);
  const milli = parseInt(whole || '0', 10) * 1000 + parseInt(fracPadded, 10);
  if (Number.isNaN(milli)) return 0;
  return neg ? -milli : milli;
}

export function fromMilli(milli: number): string {
  const neg = milli < 0;
  const qtyCents = Math.round(Math.abs(milli) / 10);
  const whole = Math.floor(qtyCents / 100);
  const frac = String(qtyCents % 100).padStart(2, '0');
  return `${neg && qtyCents > 0 ? '-' : ''}${whole}.${frac}`;
}

export function multiplyQtyByMoney(qtyMilli: number, priceCents: number): number {
  // (qtyMilli / 1000) * priceCents -> rounded to nearest cent
  return Math.round((qtyMilli * priceCents) / 1000);
}

export function multiplyQtyByFactor(qtyMilli: number, factorMilli: number): number {
  // (qtyMilli / 1000) * (factorMilli / 1000) * 1000 -> rounded to nearest milli-unit
  return Math.round((qtyMilli * factorMilli) / 1000);
}

export function isWholeMilli(milli: number): boolean {
  return Math.abs(milli) % 1000 === 0;
}
