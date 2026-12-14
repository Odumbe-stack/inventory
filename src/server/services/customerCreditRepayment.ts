import { toCents } from '../decimal.ts';

export function calculateOutstandingCreditCents(
  creditBalances: readonly (string | number | null | undefined)[],
  settledRepayments: readonly (string | number | null | undefined)[],
): number {
  const creditIssuedCents = creditBalances.reduce<number>((total, value) => total + toCents(value), 0);
  const repaidCents = settledRepayments.reduce<number>((total, value) => total + toCents(value), 0);
  return Math.max(0, creditIssuedCents - repaidCents);
}

export function isMatchingCreditRepayment(
  existing: { amount: string | number; method: string },
  incoming: { amountCents: number; method: string },
): boolean {
  return toCents(existing.amount) === incoming.amountCents && existing.method === incoming.method;
}
