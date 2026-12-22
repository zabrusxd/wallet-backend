import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calculateAccountBalance,
  calculateMonthlyStats,
  type LedgerTransaction,
} from '../../src/wallet/wallet.domain.js';

let nextId = 1;

function tx(overrides: Partial<LedgerTransaction>): LedgerTransaction {
  return {
    id: nextId++,
    accountFromId: null,
    accountToId: null,
    amountCents: 1000,
    status: 'COMPLETED',
    parentId: null,
    createdAt: new Date('2026-01-15T10:00:00.000Z'),
    ...overrides,
  };
}

describe('calculateAccountBalance', () => {
  it('sums completed incoming and outgoing transactions', () => {
    const transactions = [
      tx({ accountToId: 101, amountCents: 250010 }),
      tx({ accountFromId: 101, accountToId: 801, amountCents: 19999 }),
      tx({ accountFromId: 101, amountCents: 2000 }),
    ];
    assert.deepEqual(calculateAccountBalance(101, transactions), {
      balanceCents: 228011,
      availableCents: 228011,
    });
  });

  it('ignores failed transactions and pending credits', () => {
    const transactions = [
      tx({ accountToId: 101, amountCents: 1000 }),
      tx({
        accountFromId: 101,
        accountToId: 801,
        amountCents: 500,
        status: 'FAILED',
      }),
      tx({ accountToId: 101, amountCents: 700, status: 'HELD' }),
    ];
    assert.deepEqual(calculateAccountBalance(101, transactions), {
      balanceCents: 1000,
      availableCents: 1000,
    });
  });

  it('subtracts an open outgoing hold from available only', () => {
    const transactions = [
      tx({ accountToId: 101, amountCents: 100000 }),
      tx({
        accountFromId: 101,
        accountToId: 801,
        amountCents: 30000,
        status: 'HELD',
      }),
    ];
    assert.deepEqual(calculateAccountBalance(101, transactions), {
      balanceCents: 100000,
      availableCents: 70000,
    });
  });

  it('does not subtract a hold that was captured by a completed child', () => {
    const hold = tx({
      accountFromId: 101,
      accountToId: 801,
      amountCents: 4567,
      status: 'HELD',
    });
    const capture = tx({
      accountFromId: 101,
      accountToId: 801,
      amountCents: 4567,
      status: 'COMPLETED',
      parentId: hold.id,
    });
    assert.deepEqual(calculateAccountBalance(101, [hold, capture]), {
      balanceCents: -4567,
      availableCents: -4567,
    });
  });

  it('does not subtract a hold whose child failed', () => {
    const hold = tx({
      accountFromId: 101,
      accountToId: 801,
      amountCents: 2500,
      status: 'HELD',
    });
    const failure = tx({
      accountFromId: 101,
      accountToId: 801,
      amountCents: 2500,
      status: 'FAILED',
      parentId: hold.id,
    });
    assert.deepEqual(calculateAccountBalance(101, [hold, failure]), {
      balanceCents: 0,
      availableCents: 0,
    });
  });

  it('counts a completed child refund on top of the original payment', () => {
    const payment = tx({
      accountFromId: 101,
      accountToId: 801,
      amountCents: 19999,
    });
    const refund = tx({
      accountFromId: 801,
      accountToId: 101,
      amountCents: 5000,
      parentId: payment.id,
    });
    assert.deepEqual(calculateAccountBalance(101, [payment, refund]), {
      balanceCents: -14999,
      availableCents: -14999,
    });
  });
});

describe('calculateMonthlyStats', () => {
  const accounts = [
    { id: 101, currency: 'USD' },
    { id: 103, currency: 'EUR' },
  ];

  it('cuts months by UTC regardless of the timestamp offset', () => {
    const transactions = [
      // 2026-01-31 23:59:59.999 UTC stays in January.
      tx({
        accountToId: 101,
        amountCents: 2000,
        createdAt: new Date('2026-01-31T23:59:59.999Z'),
      }),
      // 2026-01-31 23:30 at -05:00 is February in UTC.
      tx({
        accountFromId: 101,
        accountToId: 801,
        amountCents: 1234,
        createdAt: new Date('2026-02-01T04:30:00.000Z'),
      }),
    ];
    assert.deepEqual(calculateMonthlyStats(accounts, transactions), [
      {
        month: '2026-01',
        currency: 'USD',
        incomeCents: 2000,
        expenseCents: 0,
        count: 1,
      },
      {
        month: '2026-02',
        currency: 'USD',
        incomeCents: 0,
        expenseCents: 1234,
        count: 1,
      },
    ]);
  });

  it('excludes transfers between the user-owned accounts', () => {
    const transactions = [
      tx({ accountFromId: 101, accountToId: 101, amountCents: 1000 }),
      // 101 and 103 both belong to the user in this test.
      tx({ accountFromId: 101, accountToId: 103, amountCents: 5000 }),
    ];
    const userAccounts = [
      { id: 101, currency: 'USD' },
      { id: 103, currency: 'EUR' },
    ];
    assert.deepEqual(calculateMonthlyStats(userAccounts, transactions), []);
  });

  it('counts deposits, withdrawals and refunds by direction and month', () => {
    const transactions = [
      tx({
        accountToId: 101,
        amountCents: 5000,
        createdAt: new Date('2026-01-10T00:00:00Z'),
      }),
      tx({
        accountFromId: 101,
        accountToId: 801,
        amountCents: 2000,
        createdAt: new Date('2026-01-11T00:00:00Z'),
      }),
      tx({
        accountFromId: 801,
        accountToId: 101,
        amountCents: 500,
        createdAt: new Date('2026-02-02T00:00:00Z'),
      }),
      tx({
        accountToId: 101,
        amountCents: 7000,
        status: 'HELD',
        createdAt: new Date('2026-02-03T00:00:00Z'),
      }),
      tx({
        accountFromId: 101,
        amountCents: 9000,
        status: 'FAILED',
        createdAt: new Date('2026-02-04T00:00:00Z'),
      }),
    ];
    assert.deepEqual(calculateMonthlyStats(accounts, transactions), [
      {
        month: '2026-01',
        currency: 'USD',
        incomeCents: 5000,
        expenseCents: 2000,
        count: 2,
      },
      {
        month: '2026-02',
        currency: 'USD',
        incomeCents: 500,
        expenseCents: 0,
        count: 1,
      },
    ]);
  });

  it('keeps different currencies in separate entries', () => {
    const transactions = [
      tx({ accountToId: 101, amountCents: 1000 }),
      tx({ accountToId: 103, amountCents: 2000 }),
    ];
    assert.deepEqual(calculateMonthlyStats(accounts, transactions), [
      {
        month: '2026-01',
        currency: 'EUR',
        incomeCents: 2000,
        expenseCents: 0,
        count: 1,
      },
      {
        month: '2026-01',
        currency: 'USD',
        incomeCents: 1000,
        expenseCents: 0,
        count: 1,
      },
    ]);
  });
});
