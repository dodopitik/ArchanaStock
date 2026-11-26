# Requirements Document

## Introduction

This feature redesigns the finance/keuangan section of the Archana Caps thrift-hat
inventory app so money bookkeeping is clear and traceable, especially when the owner
withdraws large amounts for personal needs or covers a restock shortfall with personal money.

Today the profit split (default 70% putar modal / 20% owner / 10% tabungan) is a
display-only calculation. Owner draws and operational costs are kept as a flat list of
expenses that simply reduce a derived "cash bisnis" figure, and "budget restock" was
computed from sales without truly reflecting owner draws. The owner finds this confusing.

The redesign introduces three real running-balance buckets (Putar Modal, Owner, Tabungan),
records every money movement as a dated ledger transaction, and tracks two symmetric owner
positions: an owner debt (Kasbon/Utang Owner) when the owner withdraws more than their share,
and an owner capital balance (Talangan Owner) when the owner injects personal money to cover a
restock shortfall. Cash on hand always equals the sum of the three bucket balances, so the
owner can always trace where the money went.

### Design Assumptions (carried into the design phase for confirmation)

These choices were made to keep the bookkeeping model consistent. They can be revisited
during design:

- **Operational expenses** are paid from the **Putar Modal** bucket (the operating fund).
- **Restock purchases** are paid from the **Putar Modal** bucket.
- **Savings deposit** moves money from **Putar Modal → Tabungan**; **savings withdrawal**
  moves money from **Tabungan → Putar Modal**. Both are internal transfers, so they do not
  change total cash on hand.
- The **per-item operational cost** (`biayaOperasionalPerItem`) is treated as a cost that is
  consumed at sale time and does not enter any bucket.
- **Owner_Debt** and **Owner_Capital** are mutually exclusive: an owner capital injection
  first settles any outstanding Owner_Debt before increasing Owner_Capital, and an owner
  withdrawal first settles any outstanding Owner_Capital before reducing the Owner balance.

## Glossary

- **Finance_System**: The bookkeeping subsystem responsible for recording financial
  transactions, maintaining bucket balances, and producing the ledger.
- **Putar_Modal**: The restock/operating fund bucket. Receives the recovered cost of sold
  items plus the configured percentage of net profit; pays for restock purchases and
  operational expenses.
- **Owner**: The owner-share bucket. Receives the configured percentage of net profit and is
  the first source for owner withdrawals.
- **Tabungan**: The savings bucket. Receives the configured percentage of net profit.
- **Bucket**: One of Putar_Modal, Owner, or Tabungan; each has a running balance in IDR.
- **Net_Profit**: For a sold item, the sold price minus the item cost price minus the
  per-item operational cost defined by the finance configuration active on the sale date.
- **Recovered_Cost**: For a sold item, the item cost price returned to Putar_Modal at sale.
- **Owner_Debt**: The Kasbon/Utang Owner receivable, representing money the owner withdrew in
  excess of the Owner balance (effectively borrowed from Putar_Modal/Tabungan).
- **Owner_Capital**: The Talangan Owner payable, representing personal money the owner
  injected into the business (e.g., to cover a restock shortfall) that the business still
  owes back to the owner.
- **Cash_Bisnis**: The real cash on hand, equal to the sum of the three bucket balances.
- **Modal_Awal**: The initial capital invested in inventory, equal to the total cost price of
  all items purchased on or before the first recorded sale date; tracked separately from
  Cash_Bisnis.
- **Ledger**: The dated, chronological record of all financial transactions and their effect
  on bucket balances.
- **Transaction**: A recorded money movement of one of these types: sale, restock purchase,
  owner withdrawal, owner capital injection, operational expense, savings deposit, savings
  withdrawal.
- **Finance_Config**: The configurable settings (per-item operational cost and the three
  allocation percentages) with effective start dates, stored as a dated history.

## Requirements

### Requirement 1: Net profit allocation on a sale

**User Story:** As the owner, I want each sale to feed real bucket balances, so that the
profit split reflects actual money on hand instead of a display-only calculation.

#### Acceptance Criteria

1. WHEN an item is recorded as sold, THE Finance_System SHALL increase the Putar_Modal
   balance by the Recovered_Cost of the item.
2. WHEN an item is recorded as sold, THE Finance_System SHALL compute Net_Profit as the sold
   price minus the item cost price minus the per-item operational cost defined by the
   Finance_Config active on the sale date.
3. WHEN an item is recorded as sold, THE Finance_System SHALL allocate Net_Profit across the
   Putar_Modal, Owner, and Tabungan balances using the allocation percentages from the
   Finance_Config active on the sale date.
4. THE Finance_System SHALL allocate Net_Profit such that the sum of the three allocations
   equals Net_Profit, assigning any rounding remainder to the Putar_Modal balance.
5. IF the computed Net_Profit for a sold item is negative, THEN THE Finance_System SHALL
   apply the negative allocation proportionally so the three Bucket balances decrease and
   the sum of the three allocations still equals Net_Profit.

### Requirement 2: Cash on hand equals the sum of buckets

**User Story:** As the owner, I want cash bisnis to always equal the total of the three
buckets, so that I can trust the headline number.

#### Acceptance Criteria

1. THE Finance_System SHALL compute Cash_Bisnis as the sum of the Putar_Modal, Owner, and
   Tabungan balances.
2. WHEN any Transaction changes a Bucket balance, THE Finance_System SHALL recompute
   Cash_Bisnis from the updated Bucket balances.

### Requirement 3: Owner withdrawal within the Owner balance

**User Story:** As the owner, I want normal withdrawals to come from my own share, so that
taking my money does not touch the restock fund.

#### Acceptance Criteria

1. WHEN an owner withdrawal is recorded AND Owner_Capital is zero AND the withdrawal amount
   is less than or equal to the Owner balance, THE Finance_System SHALL decrease the Owner
   balance by the withdrawal amount.
2. WHEN an owner withdrawal is recorded AND Owner_Capital is zero AND the withdrawal amount
   is less than or equal to the Owner balance, THE Finance_System SHALL leave the Putar_Modal
   and Tabungan balances unchanged.

### Requirement 4: Owner over-draw creates owner debt

**User Story:** As the owner, I want a large withdrawal that exceeds my share to be recorded
as a debt I owe the business, so that I can see I borrowed from the restock and savings funds.

#### Acceptance Criteria

1. IF an owner withdrawal amount exceeds the Owner balance, THEN THE Finance_System SHALL
   reduce the Owner balance to zero.
2. IF an owner withdrawal amount exceeds the Owner balance, THEN THE Finance_System SHALL
   increase Owner_Debt by the excess amount, where the excess equals the withdrawal amount
   minus the Owner balance before the withdrawal.
3. IF an owner withdrawal amount exceeds the Owner balance, THEN THE Finance_System SHALL
   reduce the Putar_Modal balance by the excess amount, and SHALL reduce the Tabungan balance
   by any portion that exceeds the Putar_Modal balance.
4. THE Finance_System SHALL display the current Owner_Debt balance in the finance view.

### Requirement 5: Owner debt repayment from future allocations

**User Story:** As the owner, I want future owner profit shares to pay back my debt first, so
that the borrowed money returns to the business before I take more.

#### Acceptance Criteria

1. WHILE Owner_Debt is greater than zero, WHEN Net_Profit is allocated to the Owner share,
   THE Finance_System SHALL apply the Owner allocation to reduce Owner_Debt before increasing
   the Owner balance.
2. WHEN an Owner allocation reduces Owner_Debt, THE Finance_System SHALL restore the repaid
   amount to the Putar_Modal balance, and to the Tabungan balance for any portion originally
   borrowed from Tabungan.
3. IF an Owner allocation is larger than the outstanding Owner_Debt, THEN THE Finance_System
   SHALL clear Owner_Debt to zero and increase the Owner balance by the remaining amount.

### Requirement 6: Restock purchases draw from Putar Modal

**User Story:** As the owner, I want buying new stock to spend the restock fund, so that the
fund reflects what is left to buy more inventory.

#### Acceptance Criteria

1. WHEN a restock purchase is recorded, THE Finance_System SHALL decrease the Putar_Modal
   balance by the purchase cost.
2. IF a restock purchase cost exceeds the Putar_Modal balance, THEN THE Finance_System SHALL
   record the purchase and display a warning that the restock fund is insufficient, and SHALL
   offer to record the shortfall as an owner capital injection (Requirement 7).

### Requirement 7: Owner capital injection (Talangan Owner)

**User Story:** As the owner, I want covering a restock shortfall with my personal money to be
recorded as money the business owes me, so that I can see I funded the business and get it
back later.

#### Acceptance Criteria

1. WHEN an owner capital injection of an amount is recorded, THE Finance_System SHALL increase
   the Putar_Modal balance by the injected amount.
2. IF Owner_Debt is greater than zero WHEN an owner capital injection is recorded, THEN THE
   Finance_System SHALL first apply the injected amount to reduce Owner_Debt (down to zero),
   restoring the repaid amount to the Putar_Modal balance and to the Tabungan balance for any
   portion originally borrowed from Tabungan.
3. THE Finance_System SHALL increase Owner_Capital by the portion of the injected amount not
   applied to Owner_Debt.
4. THE Finance_System SHALL display the current Owner_Capital (Talangan Owner) balance in the
   finance view.

### Requirement 8: Owner capital repayment on withdrawal

**User Story:** As the owner, I want my withdrawals to first return the personal money I put
in, so that I recover my talangan before it counts as taking my profit share.

#### Acceptance Criteria

1. WHILE Owner_Capital is greater than zero, WHEN an owner withdrawal is recorded, THE
   Finance_System SHALL apply the withdrawal to reduce Owner_Capital before reducing the Owner
   balance, decreasing the Putar_Modal balance by the amount applied to Owner_Capital.
2. IF a withdrawal is larger than the outstanding Owner_Capital, THEN THE Finance_System SHALL
   clear Owner_Capital to zero and apply the remaining withdrawal amount according to
   Requirement 3 and Requirement 4.

### Requirement 9: Operational expenses draw from Putar Modal

**User Story:** As the owner, I want operational costs to be paid from the operating fund, so
that everyday expenses are accounted for in the running balances.

#### Acceptance Criteria

1. WHEN an operational expense is recorded, THE Finance_System SHALL decrease the Putar_Modal
   balance by the expense amount.
2. THE Finance_System SHALL treat the per-item operational cost (Net_Profit deduction) and the
   manually recorded operational expenses as two distinct cost streams and SHALL NOT apply the
   same cost in both streams for the same expense.
3. WHERE both the per-item operational cost is greater than zero AND manual operational
   expenses exist for an overlapping period, THE Finance_System SHALL display a notice warning
   the owner of potential double counting and SHALL allow the per-item operational cost to be
   set to zero.

### Requirement 9b: Initial capital (Modal Awal) tracking

**User Story:** As the owner, I want to see how much startup capital I put into inventory
before the business started earning, so that cash on hand is not confused with my initial
investment.

#### Acceptance Criteria

1. THE Finance_System SHALL compute Modal_Awal as the total cost price of all items purchased
   on or before the date of the first recorded sale.
2. THE Finance_System SHALL display Modal_Awal separately from Cash_Bisnis and SHALL NOT count
   Modal_Awal as an outflow when computing Cash_Bisnis.
3. WHERE Cash_Bisnis is negative, THE Finance_System SHALL indicate that the shortfall is
   being covered by Modal_Awal or owner capital, so the owner understands the negative figure.

### Requirement 10: Savings deposits and withdrawals as internal transfers

**User Story:** As the owner, I want to move money in and out of savings, so that I can set
aside or reclaim reserves without losing track of total cash.

#### Acceptance Criteria

1. WHEN a savings deposit is recorded, THE Finance_System SHALL increase the Tabungan balance
   by the deposit amount and decrease the Putar_Modal balance by the same amount.
2. WHEN a savings withdrawal is recorded, THE Finance_System SHALL decrease the Tabungan
   balance by the withdrawal amount and increase the Putar_Modal balance by the same amount.
3. IF a savings withdrawal amount exceeds the Tabungan balance, THEN THE Finance_System SHALL
   reject the withdrawal and display an error message.

### Requirement 11: Dated transaction ledger with running balances

**User Story:** As the owner, I want every money movement recorded with a date and a running
balance, so that I can trace exactly where the money went.

#### Acceptance Criteria

1. WHEN any Transaction is recorded, THE Finance_System SHALL create a Ledger entry
   containing the transaction date, transaction type, amount, affected Bucket names, and a
   description.
2. THE Finance_System SHALL display Ledger entries in chronological order by transaction date.
3. THE Finance_System SHALL display, for each Ledger entry, the resulting balance of each
   affected Bucket after the Transaction.
4. WHERE a reporting period (daily, weekly, monthly, or all) is selected, THE Finance_System
   SHALL display only Ledger entries whose transaction date falls within the selected period.

### Requirement 12: Transaction persistence and balance reconstruction

**User Story:** As the owner, I want my financial records saved, so that balances are correct
every time I open the app.

#### Acceptance Criteria

1. WHEN a Transaction is recorded, THE Finance_System SHALL persist the Transaction to the
   Supabase database.
2. WHEN the finance view loads, THE Finance_System SHALL reconstruct the Putar_Modal, Owner,
   Tabungan, Owner_Debt, and Owner_Capital balances from the persisted Transactions.
3. FOR ALL persisted Transactions, reconstructing balances from the Transactions SHALL
   produce Bucket balances whose sum equals Cash_Bisnis (round-trip consistency).

### Requirement 13: Configurable allocation percentages with effective dates

**User Story:** As the owner, I want to change the profit-split percentages over time, so that
past sales keep using the rates that applied when they happened.

#### Acceptance Criteria

1. WHERE a Finance_Config is saved, THE Finance_System SHALL require the sum of the
   Putar_Modal, Owner, and Tabungan percentages to equal 100.
2. IF the sum of the allocation percentages is not 100, THEN THE Finance_System SHALL reject
   the Finance_Config and display a validation message.
3. WHEN a Finance_Config is saved, THE Finance_System SHALL record the Finance_Config with an
   effective start date.
4. WHEN allocating Net_Profit for a sold item, THE Finance_System SHALL use the Finance_Config
   whose effective start date is the latest date on or before the item sale date.

### Requirement 14: Initialization from existing data

**User Story:** As the owner, I want my existing sales and expenses reflected in the new
buckets, so that I do not start from zero or lose history.

#### Acceptance Criteria

1. WHEN the redesigned bookkeeping is activated for an account with existing data, THE
   Finance_System SHALL derive initial Bucket balances from the existing sold items and
   recorded expenses.
2. WHEN deriving initial balances from an existing sold item, THE Finance_System SHALL apply
   the same allocation rules defined in Requirement 1 using the Finance_Config active on that
   item sale date.

### Requirement 15: Indonesian localization and currency formatting

**User Story:** As the owner, I want the finance view in Indonesian with Rupiah amounts, so
that it matches the rest of the app.

#### Acceptance Criteria

1. THE Finance_System SHALL format all monetary values as Indonesian Rupiah (IDR) with no
   fractional digits.
2. THE Finance_System SHALL present all finance labels and messages in Indonesian.
