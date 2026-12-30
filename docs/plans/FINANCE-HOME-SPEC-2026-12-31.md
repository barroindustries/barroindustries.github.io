# Finance home (Finance › Money Plan) — 2026-12-31

Owner's ask (2026-12-31): "finance is very important here, i want to see analytics and insights and schedules". He chose the daily page with the calendar one press away, and layout A for the whole system (one table, a panel beside it), "better and professional" and with no function lost. It stands on `MONEY-PLAN-SPEC-2026-12-29.md`; every rule there still holds.

## Screens (one chip, they link to each other)
- **Plan**: one sentence (things to do, crew pay, the shortage), five figures, "Do these first", the cash line (the plan, and confirmed money only), the schedule as a list, a calendar or 8 weeks, the bank check, what is not counted.
- **To collect** and **Bills**: opened from their figures on Plan. Every open and closed row, one search, one filter, a download.
- **Budget**: one table per month; a line opens to what it was spent on and what is still to pay.
- **Reports**: what the numbers say, money in and out, sales won, by month, job profit.
A row opens its record in a 420px panel, or over the screen on a phone. The look is one CSS block at the top of `js/screens/money-today.js`.

## Rules
1. One plan. `dayPlan()` walks the same list as `forecast()` (`MoneyPlan.planEvents`), so the lowest day is the same everywhere.
2. A late client is counted only once there is a day. Follow up saves `askedOn`, `askNext`, `askNote`, `askedByName`, and with a promised day also `expectedDate` and `plan: count`. A follow-up always leaves a next day.
3. The bank and the cash box are checked every Monday; an account not checked since this week's Monday is the first thing to do.
4. Safe to spend = the lowest day of all 8 weeks less the cash to keep (`finance_config/money_plan.floor`, 50,000 until set). Never below zero.
5. Advice is worked out, never typed, and one client is named once. Crew pay is never offered as the thing to delay.
6. A sale counts in the month of a job's first payment, for the whole contract.
7. Bank history: months from the bank's own records up to `through`; the books take over the day after. The company's part is `finance_config/money_history` (Finance reads it); the owner's part is `owner_history/bank` (the President only, in the rules). Staff's months leave out owner withdrawals, as the budget does.
8. A job with no materials or no labor typed is shown as "Costs not complete" and is not judged against the goal.

## Files
`js/money-today-core.js` (pure), `js/screens/money-today.js` (draws every screen), `js/screens/money-plan.js` (reads, saves, owns the forms), `js/money-plan-core.js`, `js/screens/finance.js`, `firestore.rules` (`owner_history`). Tests: `tests/money-today-core.test.mjs`, `tests/money-plan-screens.test.mjs`.

## Going live
Rules first, then the app. The bank history file and the opening list are private files loaded inside the app by the President; never in this repo.
