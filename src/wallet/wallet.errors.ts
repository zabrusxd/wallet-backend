import { GraphQLError } from 'graphql';

export type WalletErrorCode =
  | 'INVALID_AMOUNT'
  | 'ACCOUNT_NOT_FOUND'
  | 'INSUFFICIENT_FUNDS'
  | 'CURRENCY_MISMATCH'
  | 'SELF_TRANSFER';

export function walletError(
  message: string,
  code: WalletErrorCode,
): GraphQLError {
  return new GraphQLError(message, { extensions: { code } });
}
