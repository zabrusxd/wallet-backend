import { Field, Float, InputType, Int } from '@nestjs/graphql';

@InputType()
export class DepositInput {
  @Field(() => Int)
  accountId!: number;

  @Field(() => Float)
  amount!: number;
}

@InputType()
export class WithdrawInput {
  @Field(() => Int)
  accountId!: number;

  @Field(() => Float)
  amount!: number;
}

@InputType()
export class TransferInput {
  @Field(() => Int)
  fromAccountId!: number;

  @Field(() => Int)
  toAccountId!: number;

  @Field(() => Float)
  amount!: number;
}
