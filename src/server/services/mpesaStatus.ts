export function isDarajaPendingResult(
  resultCode?: string | number,
  resultDescription?: string,
  errorCode?: string,
  errorMessage?: string,
): boolean {
  const hasResultCode = resultCode !== undefined && resultCode !== null && String(resultCode).trim() !== '';
  const numericResultCode = hasResultCode ? Number(resultCode) : Number.NaN;
  const description = [resultDescription, errorMessage].filter(Boolean).join(' ').toLowerCase();

  return numericResultCode === 4999 ||
    errorCode === '500.001.1001' ||
    description.includes('still under processing') ||
    description.includes('still processing') ||
    description.includes('being processed');
}
