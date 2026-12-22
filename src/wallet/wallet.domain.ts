import { dbAmountToCents } from './money.js';

export type LedgerStatus = 'HELD' | 'COMPLETED' | 'FAILED';

export interface LedgerTransaction {
  id: number;
  accountFromId: number | null;
  accountToId: number | null;
  amountCents: number;
  status: LedgerStatus;
  parentId: number | null;
  createdAt: Date;
}

export interface AccountBalance {
  balanceCents: number;
  availableCents: number;
}

export interface MonthlyStatsEntry {
  month: string;
  currency: string;
  incomeCents: number;
  expenseCents: number;
  count: number;
}

interface StoredTransaction {
  id: number;
  accountFromId: number | null;
  accountToId: number | null;
  amount: { toString(): string } | number | string;
  status: string;
  parentId: number | null;
  createdAt: Date;
}

export function toLedgerTransaction(row: StoredTransaction): LedgerTransaction {
  return {
    id: row.id,
    accountFromId: row.accountFromId,
    accountToId: row.accountToId,
    amountCents: dbAmountToCents(row.amount),
    status: row.status as LedgerStatus,
    parentId: row.parentId,
    createdAt: row.createdAt,
  };
}

/**
 * Balance is the net of COMPLETED transactions. Available additionally
 * subtracts every HELD outgoing transaction that has no child yet: a child
 * (COMPLETED or FAILED) means the hold was captured or released.
 */
export function calculateAccountBalance(
  accountId: number,
  transactions: readonly LedgerTransaction[],
): AccountBalance {
  let balanceCents = 0;
  for (const tx of transactions) {
    if (tx.status !== 'COMPLETED') continue;
    if (tx.accountToId === accountId) balanceCents += tx.amountCents;
    if (tx.accountFromId === accountId) balanceCents -= tx.amountCents;
  }

  const resolvedHoldIds = new Set<number>();
  for (const tx of transactions) {
    if (tx.parentId !== null) resolvedHoldIds.add(tx.parentId);
  }

  let availableCents = balanceCents;
  for (const tx of transactions) {
    if (
      tx.status === 'HELD' &&
      tx.accountFromId === accountId &&
      !resolvedHoldIds.has(tx.id)
    ) {
      availableCents -= tx.amountCents;
    }
  }

  return { balanceCents, availableCents };
}

/**
 * Monthly stats cover COMPLETED transactions with an external counterparty:
 * deposits and incoming transfers count as income, withdrawals and outgoing
 * transfers as expense. Transfers between the user's own accounts are
 * excluded from both and from count. Months are UTC calendar months.
 * Stats are grouped by currency because accounts may use different ones.
 */
export function calculateMonthlyStats(
  accounts: ReadonlyArray<{ id: number; currency: string }>,
  transactions: readonly LedgerTransaction[],
): MonthlyStatsEntry[] {
  const currencyByAccount = new Map<number, string>();
  for (const account of accounts) {
    currencyByAccount.set(account.id, account.currency);
  }

  const entries = new Map<string, MonthlyStatsEntry>();
  for (const tx of transactions) {
    if (tx.status !== 'COMPLETED') continue;

    const fromCurrency =
      tx.accountFromId !== null
        ? currencyByAccount.get(tx.accountFromId)
        : undefined;
    const toCurrency =
      tx.accountToId !== null
        ? currencyByAccount.get(tx.accountToId)
        : undefined;
    const incoming = toCurrency !== undefined;
    const outgoing = fromCurrency !== undefined;

    if (incoming && outgoing) continue;
    if (!incoming && !outgoing) continue;

    const currency = incoming ? toCurrency : (fromCurrency as string);
    const month = tx.createdAt.toISOString().slice(0, 7);
    const key = `${month}:${currency}`;

    let entry = entries.get(key);
    if (!entry) {
      entry = { month, currency, incomeCents: 0, expenseCents: 0, count: 0 };
      entries.set(key, entry);
    }
    if (incoming) entry.incomeCents += tx.amountCents;
    if (outgoing) entry.expenseCents += tx.amountCents;
    entry.count += 1;
  }

  return [...entries.values()].sort(
    (a, b) =>
      a.month.localeCompare(b.month) || a.currency.localeCompare(b.currency),
  );
}
