# Decisions

Why this project is built the way it is.


## Money type

Chosen: `NUMERIC(18, 2)` in PostgreSQL, integer cents inside the application,
GraphQL `Float` at the API edge (`prisma/schema.prisma`, `src/wallet/money.ts`).

The template stored amounts as `DOUBLE PRECISION`, and the seed data shows
why that is a problem: rows 2 and 3 credit 0.10 and 0.20 to Alice's account
101, which in binary floating point adds up to 0.30000000000000004. The
noise then shows up in every sum and comparison. With the template type,
Alice's account 101 would have been printed in README as
`"balance": 5723.679999999999` instead of `5723.68`, and a check such as
"available >= amount" could reject a valid operation by a tiny fraction.

The migration `20261222090000_money_constraints` converts the column to
`NUMERIC(18, 2)` with `USING round(amount::numeric, 2)`. In TypeScript every
amount is converted to integer cents once: `parseAmountToCents` for input,
`dbAmountToCents` for database rows. All arithmetic is done in cents, and the
GraphQL layer converts back to a `number` only when building the response.
The database keeps exact values and the JSON output stays clean.


## Primary keys and seed data

Chosen: `SERIAL` ids kept; the three sequences are moved past the seed in
`prisma/migrations/20261222090000_money_constraints/migration.sql`.

The seed migration inserts explicit ids (users up to 10, accounts up to 1001,
transactions up to 70) without advancing the sequences. On the first insert
after the seed PostgreSQL would try id 1 for a user or a transaction and id
101 for an account, and fail with a duplicate key error. The new migration
runs `setval(pg_get_serial_sequence(...), MAX(id))` for `users`, `accounts`
and `transactions`, so the next transaction gets id 71. I checked this by
making a deposit right after applying the migrations: it received id 71 and
the new account received the next id after 1001.

I kept integer ids instead of UUIDs because the seed and the already defined
API use them and there is no requirement for client-generated or distributed
ids. `users.name` became unique: the API looks a user up by name, and without
the index two users with the same name would make that query ambiguous.


## Balance and available

Chosen: `balance` is the net of `COMPLETED` transactions; `available` is
`balance` minus open outgoing `HELD` holds (`src/wallet/wallet.domain.ts`).

Only `COMPLETED` rows move money. `HELD` is a reservation and `FAILED` is
ignored. `parent_id` links a hold to its resolution:

- a `HELD` row with a `COMPLETED` child was captured, so the hold no longer
  blocks money and the child counts as a normal completed transaction;
- a `HELD` row with a `FAILED` child was released and blocks nothing;
- a `HELD` row without children is open: if it is outgoing for the account,
  its amount is subtracted from `available`; an incoming open hold is not
  added anywhere, because a pending credit is not spendable.

A completed child transaction (refund, reversal) is a real movement and is
counted in its own direction, not cancelled against the parent.

Example from Alice's account 101: `balance` 5723.68 is the sum of completed
rows only. Row 4 is a `HELD` 45.67 with a `COMPLETED` child (row 5), so it is
resolved and not subtracted again. Row 25 is a `HELD` 25.00 with a `FAILED`
child (row 26), so it is resolved too. Row 22 is an open `HELD` 300.00, so
`available` is 5723.68 − 300 = 5423.68. Row 27 is an incoming `HELD` deposit
of 1000.00; it is not in balance and does not change available.


## Monthly stats

Chosen: UTC calendar months; only `COMPLETED` transactions with an external
counterparty; one entry per month and currency
(`src/wallet/wallet.domain.ts`).

A month is taken from the UTC date, `createdAt.toISOString().slice(0, 7)`.
`created_at` is `timestamptz`, so UTC is the timezone of the stored value and
the result does not depend on where the server runs. The seed has boundary
cases that test this: row 10 (`2026-01-31 23:59:59.999+00`) is in January,
row 11 (`2026-01-31 23:30-05`, which is `2026-02-01 04:30Z`) is in February,
row 21 (`2026-03-01 01:00+03`, which is `2026-02-28 22:00Z`) is in February,
and row 58 (`2025-12-31 23:00-02`) is in January 2026.

One more thing had to be fixed for this: the Prisma 7 `pg` adapter replaces
the offset of a `timestamptz` text value with `+00:00` instead of converting
it, so when PostgreSQL ran in `Asia/Yekaterinburg` the timestamps came back
five hours late and row 10 moved to February. `PrismaService` now opens the
connection with `options: '-c timezone=UTC'`, and the containers also set
`TZ=UTC` and `timezone=UTC`. The domain function is timezone-independent
because it works on a properly parsed `Date`.

Income is completed money coming into one of the user's accounts from an
account that is not also the user's; expense is the same in the other
direction. Deposits and withdrawals have an empty counterparty and count as
income and expense respectively. Transfers between the user's own accounts
(rows 6, 31, 54, 55 and similar) are excluded from income, expense and
`count`, otherwise moving 1000.00 from account 101 to 102 would show up as
both income and expense. Refunds and reversals (completed rows with a
`parent_id`) are counted by direction in the month in which they happened —
a refund back to the customer is income, a chargeback out is expense.
`HELD` and `FAILED` rows are ignored. `count` is the number of transactions
included in that entry.

Amounts in different currencies are not added together. There are no exchange
rates in the data, so converting would mean inventing them. `MonthlyStats`
has an extra `currency` field and returns one entry per month and currency.
The requested README query does not select `currency`, which is why months
with two currencies appear as two rows there; adding `currency` to the
selection makes it clear (for example, Alice's February has an EUR row and a
USD row).


## Mutations and concurrency

Chosen: PostgreSQL row locks (`SELECT ... FOR UPDATE`) inside a Prisma
interactive transaction, accounts locked in ascending id order
(`src/wallet/wallet.service.ts`).

Deposit, withdrawal and transfer each run in one database transaction.
Withdrawal and transfer lock the account row(s) first, then calculate the
available amount from the transactions visible in the transaction, compare it
with the requested amount and insert the `COMPLETED` row. The lock lives in
PostgreSQL, so it works the same from any replica: a second request for the
same account waits for the first transaction to commit and then reads the
new balance. For a transfer both accounts are locked in ascending id order,
so two opposite transfers cannot deadlock. Transfers between different
currencies and transfers to the same account are rejected explicitly.

I did not keep the template's per-process promise chain (`AccountLockService`)
or the in-memory balance cache. The lock only works inside one Node process,
and nginx round-robins requests between the two replicas — there is no
sticky-session setting in `nginx.conf`, and even with one, a restart or a
request from another client would break the guarantee. An in-memory cache
would likewise be stale on the other replica, and invalidating it across
processes would need a message bus. The database is the only shared source of
truth here, so the synchronization belongs there.

Checked on two running app instances (ports 3917 and 3918) against one
PostgreSQL: 20 parallel withdrawals of 10.00 from an account holding 100.00
gave exactly 10 successes and 10 `INSUFFICIENT_FUNDS`, final balance 0.
40 parallel opposite transfers between two accounts finished without
deadlocks.


## Nested data in GraphQL

Chosen: two sequential Prisma queries per `user` call and calculation in
TypeScript; no `@ResolveField` or DataLoader
(`src/wallet/wallet.service.ts`).

The first query loads the user with accounts (`findUnique` plus
`include: { accounts }` — one SQL statement with a join). The second loads
all transactions where `account_from` or `account_to` is one of those account
ids, ordered by `createdAt DESC, id DESC`. From those rows I build each
account's transaction list, balance, available amount and the user's
monthlyStats in one pass.

For the README query this is two SQL statements in total. It is the same two
statements whether or not the client selects `transactions`, because balance,
available and monthlyStats need the transactions anyway; omitting
`transactions` only saves response serialization. The template suggested one
`include` with `incoming` and `outgoing` relations per account; that is also
reasonable at this data size, but a single `findMany` over the account ids
avoids merging two lists, deduplicating a transaction between two own
accounts and keeping the order consistent. If the dataset grew to many
thousands of transactions per user, the next step would be a SQL aggregate
for balances/stats and a paginated transaction query, not per-field
resolvers.


## Database initialization

Chosen: a separate one-shot `migrate` service in `docker-compose.yml` runs
`prisma migrate deploy` before the app starts (`Dockerfile` target `migrate`).

`db` has a healthcheck. `migrate` starts after `db` is healthy, applies the
migrations and exits. Both `app` replicas depend on it with
`condition: service_completed_successfully`, so they start only after the
schema and seed are in place and do not run migrations themselves. Two
replicas starting at the same time therefore have nothing to race on. The
migrate service is also idempotent: re-running it on an up-to-date database
applies nothing. If two migrate processes ever ran concurrently, Prisma
Migrate takes a database advisory lock around `migrate deploy` and tracks
applied migrations in `_prisma_migrations`, so the second one waits and then
finds nothing to do. In an orchestrator without Compose I would run the same
image target as a Kubernetes Job (or init container) and let the Deployment
wait for it to complete.


## Dockerfile

Chosen: multi-stage build; the final `runtime` stage is `node:24-alpine` with
production dependencies, compiled `dist` and nothing else, running as the
non-root `node` user (`Dockerfile`).

Stages:

- `deps` — installs `package-lock.json` with `npm ci` and generates the
  Prisma client; the schema is copied before install because `postinstall`
  runs `prisma generate`.
- `build` — copies the source, compiles Nest and runs `npm prune --omit=dev`.
- `migrate` — keeps the Prisma CLI and schema for the one-shot migration
  service and installs `openssl` for the schema engine.
- `runtime` — copies only `package.json`, production `node_modules` and
  `dist`; exposes 3917 and has a `HEALTHCHECK` that calls `/health` (which
  also checks the database).

The template's single stage copied the whole repository and ran `start:prod`
without building, so it did not work as shipped. The final image contains no
source, tests, TypeScript, Nest CLI, ESLint or Prisma CLI. Most of its size is
still the Node runtime and production `node_modules` (Nest, Apollo, `pg`):
roughly 200 MB in total. The Node process itself starts in about a second
after the container starts, and the container reports healthy within a few
seconds; migrations are not part of app startup, they finish in the separate
service about a second before that.


## Template conventions

Chosen: kept the Nest/Prisma/GraphQL stack, strict TypeScript, tests in
`tests/` and the commit format from `.claude/skills/git-commit`. Changed or
removed most of the other conventions from `.claude/skills`, and removed
`.claude/`, `AGENTS.md` and `CLAUDE.md` from the repository: those are
instructions for an AI agent rather than project documentation, and several
of them describe behaviour that would be wrong here.

What changed, per area:

- `architecture` — dropped the monorepo/microservices and CQRS layout
  (`wallet-gateway`, `wallet-ledger-service`, `wallet-stats-service` over
  TCP). For one wallet with three mutations and one query, a message
  transport adds two deployables, message contracts and failure modes without
  a benefit. The code is split into domain, service and resolver modules so
  it can be moved behind a transport later if needed.
- `wallet` — removed `AccountLockService` (in-process promise chain) and
  `BalanceCacheService`; replaced with database row locks and no cache, see
  "Mutations and concurrency".
- `nestjs-graphql` — removed `numberScalarMode: 'integer'`: it turns every
  TypeScript `number` into GraphQL `Int`, so money fields would lose their
  decimals. Every `Int` is annotated explicitly and money fields use `Float`.
  Kept the "no `@ResolveField`/DataLoader" approach, but load nested data
  with two queries instead of nested includes.
- `prisma` — kept migrations for schema and seed data and the rule never to
  edit an applied migration; changed the generated-client rule. The client
  in `src/generated` stays ignored by git and is generated during install and
  Docker build, so a fresh checkout does not contain thousands of generated
  lines and the client cannot be older than the schema. Added the money,
  sequence and index migration.
- `docker` — single stage replaced with the multi-stage build above;
  migrations moved from the app start command into the `migrate` service;
  no `make` inside the image (Make targets run on the host); healthcheck
  interval is 10s instead of 17s; kept port 3917 in the app and updated the
  nginx upstream from 3000 to 3917.
- `nestjs` — kept default port 3917, shutdown hooks and the startup log;
  added the `/health` controller.
- `testing` — switched from Jest to Node's built-in test runner with `tsx`:
  Jest was not installed in the template and the ESM/TypeScript setup needed
  no extra configuration this way. Specs still live in `tests/` mirroring
  `src/`.
- `git-commit` — kept imperative subjects and the `Changelog:` trailer.


## What I delegated

Chosen: the implementation was drafted with an AI coding assistant, then
reviewed and verified by me.

I used an AI assistant as a pair programmer for the code and for the first
draft of this document. I checked its result against the seed data and the
requirements: ran the migrations on a fresh PostgreSQL database, ran
`npm test`, `npm run lint` and `npm run build`, executed the README queries
and compared the numbers with manual calculations for holds, UTC boundaries
and currencies, and ran concurrent mutations against two app instances on
different ports. Docker was not available on the machine where I prepared
this, so the Compose stack itself was not run there; the first thing I would
re-check on a machine with Docker is `make up`, two app containers, a single
migration run and the README query through nginx.
