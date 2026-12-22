import { walletError } from './wallet.errors.js';

/** Upper bound for a single operation: 1,000,000,000,000.00. */
export const MAX_AMOUNT_CENTS = 100_000_000_000_000;

export function parseAmountToCents(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw walletError('Amount must be a finite number', 'INVALID_AMOUNT');
  }

  const scaled = value * 100;
  const cents = Math.round(scaled);
  if (Math.abs(scaled - cents) > 1e-6 || cents <= 0) {
    throw walletError(
      'Amount must be positive and have at most two decimal places',
      'INVALID_AMOUNT',
    );
  }
  if (cents > MAX_AMOUNT_CENTS) {
    throw walletError('Amount is too large', 'INVALID_AMOUNT');
  }
  return cents;
}

export function dbAmountToCents(
  value: { toString(): string } | number | string,
): number {
  const numeric = typeof value === 'number' ? value : Number(value.toString());
  if (!Number.isFinite(numeric)) {
    throw new Error(`Invalid amount from database: ${String(value)}`);
  }
  return Math.round(numeric * 100);
}

export function centsToAmount(cents: number): number {
  return cents / 100;
}

export function centsToDecimalString(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
