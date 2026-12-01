export function formatMoney(amount: string | number | null | undefined, currency = 'KES'): string {
  const num = Number(amount ?? 0);
  if (Number.isNaN(num)) return `${currency} 0.00`;
  return `${currency} ${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatQty(qty: string | number | null | undefined, _precision = 2): string {
  const num = Number(qty ?? 0);
  if (Number.isNaN(num)) return '0.00';
  return num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatProductQty(
  qty: string | number | null | undefined,
  allowDecimalQuantity = true
): string {
  const num = Number(qty ?? 0);
  if (Number.isNaN(num)) return allowDecimalQuantity ? '0.00' : '0';
  if (!allowDecimalQuantity) {
    return num.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });
  }
  return num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function isWholeNumberQty(val: string | number | null | undefined): boolean {
  const num = Number(val);
  if (!Number.isFinite(num)) return false;
  return Math.abs(Math.round(num * 1000)) % 1000 === 0;
}

export function formatDateTime(iso: string | Date | null | undefined, timezone = 'Africa/Nairobi'): string {
  if (!iso) return '-';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const escape = (val: string | number) => {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
