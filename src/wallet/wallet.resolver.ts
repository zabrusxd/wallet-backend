import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { DepositInput, TransferInput, WithdrawInput } from './wallet.inputs.js';
import { TransactionModel, UserModel } from './wallet.models.js';
import { WalletService } from './wallet.service.js';

@Resolver()
export class WalletResolver {
  constructor(private readonly wallet: WalletService) {}

  @Query(() => UserModel, { name: 'user', nullable: true })
  user(
    @Args('name', { type: () => String }) name: string,
  ): Promise<UserModel | null> {
    return this.wallet.getUser(name);
  }

  @Mutation(() => TransactionModel)
  deposit(
    @Args('input', { type: () => DepositInput }) input: DepositInput,
  ): Promise<TransactionModel> {
    return this.wallet.deposit(input);
  }

  @Mutation(() => TransactionModel)
  withdraw(
    @Args('input', { type: () => WithdrawInput }) input: WithdrawInput,
  ): Promise<TransactionModel> {
    return this.wallet.withdraw(input);
  }

  @Mutation(() => TransactionModel)
  transfer(
    @Args('input', { type: () => TransferInput }) input: TransferInput,
  ): Promise<TransactionModel> {
    return this.wallet.transfer(input);
  }
}
