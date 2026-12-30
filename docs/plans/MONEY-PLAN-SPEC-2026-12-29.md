# Money Plan (Finance › Money Plan) — 2026-12-29

Owner's ask (2026-12-29): a clear financial system from January, with receivables, cash flow and budgeting tracked in the system.

**What was there:** the ledger, cash journals, bank accounts, job balances, reports. **What was missing:** supplier bills, dates for money still to come, a look ahead at cash, a company budget by month.

## Rules
1. One ledger. `receivables` and `payables` are promises (who, how much, when). Money is recorded in the cash journals or by a job's Record Payment, and only those post to `/ledger`.
2. "Paid so far" is added up from the journal entries that carry `receivableId` / `payableId`. It is never stored; `firestore.rules` refuses such a key.
3. A job's own balance is the truth. Rows planned on a job only date it. A balance above the rows is reported under "To check".
4. Money in counts in the plan only when it is marked to count and its day has not passed. A bill past its day counts today. A bill can be must pay, kept aside or can wait.
5. Cash starts from the last count of each account plus what was recorded after it. With no count, from the books.
6. Budget spending is cash that left in the month: a bill payment goes to the bill's budget line, any other expense to the line that names its account, the rest to "Not in the budget".
7. Every figure is marked confirmed, estimate or not sure.
8. Owner-only items live in `owner_receivables`, `owner_payables` and `owner_budgets`: the President reads and writes them, nobody else. His screens add them in; Finance's screens never read them, and say that the plan leaves out the owner's own money. "See what Finance staff see" shows him their version.
9. A payment on an owner-only item is still one ordinary journal entry, because the bank shows it. It says "Owner withdrawal" (or "Owner deposit") with the amount, day and account, and never the name, label, reference or budget line. It is a settlement leg, never an expense; the accountant can move it to the owner's drawing account.
10. An item changes sides under a new id, and only while no payment names it.

## Files
`js/money-plan-core.js` (pure), `js/screens/money-plan.js` (lazy), `js/screens/finance.js` (chips), `js/screens/production.js` (`openProjectBillingModal(p, { onDone })`), `firestore.rules` (six collections). Tests: `tests/money-plan-core.test.mjs`, `tests/money-plan-screens.test.mjs`.

## Going live
Rules first, then the app. The opening figures are loaded inside the app (Money Plan › Load a list from a file) from a private CSV. No client name, balance or amount belongs in this repo.
