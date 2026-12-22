import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  centsToAmount,
  centsToDecimalString,
  dbAmountToCents,
  parseAmountToCents,
} from './money.js';
import {
  calculateAccountBalance,
  calculateMonthlyStats,
  toLedgerTransaction,
  type LedgerTransaction,
} from './wallet.domain.js';
import { walletError } from './wallet.errors.js';
import type {
  DepositInput,
  TransferInput,
  WithdrawInput,
} from './wallet.inputs.js';
import type { TransactionModel, UserModel } from './wallet.models.js';

interface AccountRow {
  id: number;
  currency: string;
}

function toTransactionModel(tx: LedgerTransaction): TransactionModel {
  return {
    id: tx.id,
    amount: centsToAmount(tx.amountCents),
    status: tx.status,
    accountFromId: tx.accountFromId,
    accountToId: tx.accountToId,
    parentId: tx.parentId,
    createdAt: tx.createdAt,
  };
}

@Injectable()
export class WalletService {
  constructor(private readonly prisma: PrismaService) {}

  async getUser(name: string): Promise<UserModel | null> {
    const user = await this.prisma.user.findUnique({
      where: { name },
      include: { accounts: { orderBy: { id: 'asc' } } },
    });
    if (!user) return null;

    const accountIds = user.accounts.map((account) => account.id);
    const transactionRows =
      accountIds.length === 0
        ? []
        : await this.prisma.transaction.findMany({
            where: {
              OR: [
                { accountFromId: { in: accountIds } },
                { accountToId: { in: accountIds } },
              ],
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          });
    const ledger = transactionRows.map(toLedgerTransaction);

    const accounts = user.accounts.map((account) => {
      const accountTransactions = ledger.filter(
        (tx) =>
          tx.accountFromId === account.id || tx.accountToId === account.id,
      );
      const { balanceCents, availableCents } = calculateAccountBalance(
        account.id,
        accountTransactions,
      );
      return {
        id: account.id,
        currency: account.currency,
        balance: centsToAmount(balanceCents),
        available: centsToAmount(availableCents),
        transactions: accountTransactions.map(toTransactionModel),
      };
    });

    const monthlyStats = calculateMonthlyStats(user.accounts, ledger).map(
      (entry) => ({
        month: entry.month,
        currency: entry.currency,
        income: centsToAmount(entry.incomeCents),
        expense: centsToAmount(entry.expenseCents),
        count: entry.count,
      }),
    );

    return { id: user.id, name: user.name, accounts, monthlyStats };
  }

  async deposit(input: DepositInput): Promise<TransactionModel> {
    const amountCents = parseAmountToCents(input.amount);
    return this.runInTransaction(async (tx) => {
      const account = await this.lockAccount(tx, input.accountId);
      if (!account) {
        throw walletError(
          `Account ${input.accountId} was not found`,
          'ACCOUNT_NOT_FOUND',
        );
      }
      const created = await tx.transaction.create({
        data: {
          accountToId: account.id,
          amount: centsToDecimalString(amountCents),
          status: 'COMPLETED',
          createdAt: new Date(),
        },
      });
      return toTransactionModel(toLedgerTransaction(created));
    });
  }

  async withdraw(input: WithdrawInput): Promise<TransactionModel> {
    const amountCents = parseAmountToCents(input.amount);
    return this.runInTransaction(async (tx) => {
      const account = await this.lockAccount(tx, input.accountId);
      if (!account) {
        throw walletError(
          `Account ${input.accountId} was not found`,
          'ACCOUNT_NOT_FOUND',
        );
      }
      const availableCents = await this.getAvailableCents(tx, account.id);
      if (availableCents < amountCents) {
        throw walletError('Insufficient available funds', 'INSUFFICIENT_FUNDS');
      }
      const created = await tx.transaction.create({
        data: {
          accountFromId: account.id,
          amount: centsToDecimalString(amountCents),
          status: 'COMPLETED',
          createdAt: new Date(),
        },
      });
      return toTransactionModel(toLedgerTransaction(created));
    });
  }

  async transfer(input: TransferInput): Promise<TransactionModel> {
    const amountCents = parseAmountToCents(input.amount);
    if (input.fromAccountId === input.toAccountId) {
      throw walletError(
        'Source and destination accounts must differ',
        'SELF_TRANSFER',
      );
    }

    return this.runInTransaction(async (tx) => {
      // Lock in ascending id order so concurrent opposite transfers cannot
      // deadlock on each other.
      const accountIds = [input.fromAccountId, input.toAccountId].sort(
        (a, b) => a - b,
      );
      const locked = new Map<number, AccountRow>();
      for (const accountId of accountIds) {
        const account = await this.lockAccount(tx, accountId);
        if (!account) {
          throw walletError(
            `Account ${accountId} was not found`,
            'ACCOUNT_NOT_FOUND',
          );
        }
        locked.set(accountId, account);
      }

      const from = locked.get(input.fromAccountId) as AccountRow;
      const to = locked.get(input.toAccountId) as AccountRow;
      if (from.currency.trim() !== to.currency.trim()) {
        throw walletError(
          'Transfers between accounts in different currencies are not supported',
          'CURRENCY_MISMATCH',
        );
      }

      const availableCents = await this.getAvailableCents(tx, from.id);
      if (availableCents < amountCents) {
        throw walletError('Insufficient available funds', 'INSUFFICIENT_FUNDS');
      }

      const created = await tx.transaction.create({
        data: {
          accountFromId: from.id,
          accountToId: to.id,
          amount: centsToDecimalString(amountCents),
          status: 'COMPLETED',
          createdAt: new Date(),
        },
      });
      return toTransactionModel(toLedgerTransaction(created));
    });
  }

  private runInTransaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(fn, { maxWait: 10_000, timeout: 15_000 });
  }

  private async lockAccount(
    tx: Prisma.TransactionClient,
    accountId: number,
  ): Promise<AccountRow | null> {
    if (!Number.isInteger(accountId) || accountId <= 0) return null;
    const rows = await tx.$queryRaw<AccountRow[]>`
      SELECT "id", "currency" FROM "accounts" WHERE "id" = ${accountId} FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  private async getAvailableCents(
    tx: Prisma.TransactionClient,
    accountId: number,
  ): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ available: string }>>`
      SELECT COALESCE(SUM(CASE
        WHEN t."account_to" = ${accountId} AND t."status" = 'COMPLETED' THEN t."amount"
        WHEN t."account_from" = ${accountId} AND t."status" = 'COMPLETED' THEN -t."amount"
        WHEN t."account_from" = ${accountId} AND t."status" = 'HELD'
             AND NOT EXISTS (SELECT 1 FROM "transactions" c WHERE c."parent_id" = t."id")
          THEN -t."amount"
        ELSE 0
      END), 0)::text AS available
      FROM "transactions" t
      WHERE t."account_to" = ${accountId} OR t."account_from" = ${accountId}
    `;
    return dbAmountToCents(rows[0]?.available ?? '0');
  }
}
