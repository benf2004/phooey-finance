## 2026-12-23 · New categories and payees save with the transaction

- **Decided by** Codex as the default.
- **Why** A cancelled draft should leave the household unchanged, including existing transactions that match a new payee.
- **Rejected** Saving immediately could leave unused records or link previous purchases when someone backs out.
- **Rests on** The request for creation within transaction entry, the [ledger’s payee matching behavior](src/server/ledger.ts) and [draft tests](tests/transaction-additions.test.ts).

## 2026-12-23 · Budget rows give each amount a distinct action

- **Decided by** Codex as the default.
- **Why** People can see how to edit a target, review purchases or explain the remaining balance before they click.
- **Rejected** Using a single row action would hide two of those tasks and force an extra choice.
- **Rests on** The request for clearer click targets and the separation between assigning funds and reviewing activity in [Money Matter](https://github.com/letehaha/moneymatter).
