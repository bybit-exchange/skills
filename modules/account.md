# Module: Account & Asset Management

> This module is loaded on-demand by the Bybit Trading Skill. Authentication required.

## Scenario: Account & Asset Management

User might say: "Check my balance", "Transfer from spot to derivatives", "Show today's trade history"

**View wallet balance**
```
GET /v5/account/wallet-balance?accountType=UNIFIED
```

**View fee rate**
```
GET /v5/account/fee-rate?category=linear&symbol=BTCUSDT
```

**Internal transfer (spot <-> derivatives <-> funding account)**
```
POST /v5/asset/transfer/inter-transfer
{"transferId":"uuid","coin":"USDT","amount":"1000","fromAccountType":"UNIFIED","toAccountType":"FUND"}
```

**View trade history**
```
GET /v5/execution/list?category=linear&symbol=BTCUSDT
```

**View realized PnL**
```
GET /v5/position/closed-pnl?category=linear&symbol=BTCUSDT
```

**Fixed-rate borrow (borrow USDT at fixed rate for 7 days)**
```
POST /v5/spot-margin-trade/fixedborrow
{"orderCurrency":"USDT","orderAmount":"1000","annualRate":"0.02","term":"7","repayType":"1","strategyType":"PARTIAL"}
```

**Query borrow liability breakdown**
```
GET /v5/spot-margin-trade/liability?currency=USDT
```

**Query fixed-rate borrow penalty interest (read-only)**
```
GET /v5/spot-margin-trade/fixedborrow-interest-accrued?orderId=FIXED_BORROW_example&orderCurrency=USDT&limit=10
```
This returns penalty interest records already deducted; querying does not charge interest. Use the returned opaque `nextPageCursor` for subsequent pages.

**Cancel an eligible fixed-rate borrow order**

On Mainnet, present the standard confirmation card for the specified borrow-order `orderId` and wait for human `CONFIRM` before submitting:
```
POST /v5/spot-margin-trade/fixedborrow-order-cancel
{"orderId":"FIXED_BORROW_example"}
```
`retCode=0` means the request was accepted, not that the order is already cancelled. Query `fixedborrow-order-info` afterward to confirm its final status. Cancelling an order does not repay an already matched loan.

**Repay with repayment type (fixed-rate liabilities only)**
```
POST /v5/account/repay
{"coin":"USDT","amount":"100","repaymentType":"FIXED"}
```

---

## Scenario: Trade Auto Repay

User might say: "Check my trade auto repayment setting", "Enable repayment after spot trades", "Turn off trade auto repay".

**Query the saved switch (read-only)**
```
GET /v5/spot-margin-trade/get-trade-auto-repay
```
`result.autoRepay` is a string: `"0"` disabled, `"1"` enabled. This reports the saved setting, not a repayment transaction or a guarantee that a particular trade will repay debt.

**Enable or disable the switch**

On Mainnet, first present the standard structured confirmation card with the requested switch state and explain that an eligible spot trade's credited coin may repay its own flexible-rate liability without conversion. Wait for human `CONFIRM` before sending the write:
```
POST /v5/spot-margin-trade/set-trade-auto-repay
{"autoRepay":"1"}
```
Use `{"autoRepay":"0"}` to disable; both changes follow the write-operation confirmation rules. Check `retCode` and the returned saved `result.autoRepay`, and query the switch again if the result is missing or does not match the request. Do not report a debt repayment from the switch response.

Trade auto repayment runs only in **Cross** and **Portfolio** margin modes. An **Isolated** account can save the switch, but it has no effect while the account remains in Isolated mode. This is separate from scheduled auto repayment (`get-auto-repay-mode` / `set-auto-repay-mode`); do not substitute those settings or change the user's margin mode to make this switch effective.

---

## Scenario: Export Batch Tax Reports

User might say: "Export my trading and earn tax reports", "Download all my tax reports for the last year", "Check my tax report batch".

1. Confirm the requested date range and report categories. Use Unix timestamps in **seconds**; the start must be within the latest **18 months**, and the interval must not exceed **12 months**.
2. Submit `POST /v5/fht/compliance/tax/private/batch_create`. `items` must contain **1–50** entries by default (the limit is configurable); each entry has string `type` and `number` fields. `type=ALL` expands to all export pairs mapped for the current site; its `number` field is required but ignored (send an empty string), and other submitted entries are ignored. `number=ALL` is invalid unless `type=ALL`.
3. Duplicate `type`/`number` pairs are de-duplicated case-insensitively. Expansion is limited to **500** entries by default (configurable). Only an unfinished `ALL` batch blocks another `ALL` batch for the same user; ordinary batches may run concurrently.
4. The API returns after writing the batch and child records locally with pending status. Downstream big-data export requests run asynchronously. Save `result.batchId`; do not report the export as complete until all children reach terminal status.
5. Poll `GET /v5/fht/compliance/tax/private/batch_query?batchId=<batchId>` every **30 seconds**, using the same authenticated user. Inspect every child in `result.items`: `0` pending, `1` generating, `2` succeeded, `-1` failed. Report partial failures instead of treating a successful HTTP response as a completed batch.
6. A successful child's `url` is a JSON-encoded string containing `Files` and `Basepath`, matching the legacy URL endpoint; parse it as download information rather than treating the string as a direct URL. `queryId` is assigned when the child is created and may already be present while its status is `0`.

Creating a batch requires **Exchange History read-write permission** and starts an asynchronous export task. Follow the skill's write-operation confirmation rules. Querying a batch is read-only and uses Exchange History read permission. The create endpoint is rate-limited to **5/s per UID + Path**; query is **20/s per UID + Path**.

---

## Scenario: Referral Identity, Invitations, Commissions, and Campaign Rewards

User might say: "Show my referral profile", "List my invited friends", "Check my referral commissions", "What rewards does the referral campaign offer?".

These four authenticated POST endpoints are **read-only queries** and do not require a write-operation confirmation card. The authenticated user comes from gateway context; invitee-ID filters do not change the caller identity.

1. Query `POST /v5/referral/user/identity-profile` with `{}` for the current user's affiliate and inviter relationships and available commission summary.
2. Query `POST /v5/referral/user/invitations` for invited-friend records. Use this endpoint's **camelCase** fields, for example `{"page":1,"pageSize":10,"friendStatus":4}` for qualified friends. Display `userIdMask` rather than the unencrypted `userId`, and honor `notShowCommission` when displaying commission information.
3. Query `POST /v5/referral/commission/records` for commission history. Use this endpoint's **camelCase** fields, for example `{"page":1,"pageSize":10,"productLine":1}` for spot commissions. Keep monetary values and commission rates as strings; distinguish awaiting-credit records from settled records.
4. Query `POST /v5/referral/campaign/rewards` with `{}` for current-site rules and configured rewards. Parse each `result.tasks[]` JSON string and require `schemaVersion=2` before interpreting its tasks. The embedded V2 JSON also uses camelCase. A parsing failure or unknown version means the campaign could not be interpreted, not that it has no tasks. Report these as campaign configurations, not the user's task progress, claimed rewards, payouts, or actual commission tier.

For record queries, validate any supplied times as `YYYY-MM-DD HH:mm:ss` before sending them, and use `page` / `pageSize` with `result.total` for pagination. Do not infer a default past-week window. These contracts come from the spec's service/Proto analysis; endpoint deployment and final gateway serialization have not been verified.

---

## Insufficient Balance — Transfer Guide

When an operation fails due to insufficient balance, assist the user by checking if funds are available elsewhere.

### Behavior

```
Operation fails: insufficient balance
    |
    v
Step 1: Check sub-account funding account
  ├── Has enough → inform user and ask if they want to transfer
  └── Not enough → continue
    |
    v
Step 2: Check master funding account
  ├── Has enough → inform user and ask if they want to transfer
  └── Not available → continue
    |
    v
Step 3: No available source found
  → Report insufficient balance only. No further guidance.
```

### Rules

1. Only check sub-account internal balance and master funding account.
2. If funds are found: inform user, wait for explicit transfer request before executing.
3. If no funds found or unable to determine: report "insufficient balance" only — no suggestions, no app links.
4. This guide does not modify existing transfer execution behavior. User-initiated transfers execute as normal regardless of source.

### Permission Error Handling

When a transfer fails due to permission restrictions, the permission name can be identified from the error response:

| retCode | Blocked Permission |
|---------|--------------------|
| 131234  | Transfer In        |
| 131235  | Transfer Out       |

Guide the user to enable the corresponding permission in App settings.

---

## API Reference

### Account (authentication required)

| Endpoint | Path | Method | Required Params | Optional Params | Categories |
|----------|------|--------|----------------|-----------------|------------|
| Wallet Balance | `/v5/account/wallet-balance` | GET | accountType | coin | — |
| Asset Overview | `/v5/asset/asset-overview` | GET | — | accountType, memberId, valuationCurrency | — |
| Account Info | `/v5/account/info` | GET | — | — | — |
| Borrow History | `/v5/account/borrow-history` | GET | — | currency, startTime, endTime, limit, cursor | — |
| Set Collateral | `/v5/account/set-collateral-switch` | POST | coin, collateralSwitch | — | — |
| Collateral Info | `/v5/account/collateral-info` | GET | — | currency | — |
| Coin Greeks | `/v5/asset/coin-greeks` | GET | — | baseCoin | option |
| Fee Rate | `/v5/account/fee-rate` | GET | category | symbol, baseCoin | spot, linear, inverse, option |
| Transaction Log | `/v5/account/transaction-log` | GET | — | accountType, category, currency, baseCoin, type, startTime, endTime, limit, cursor | — |
| Contract Transaction Log | `/v5/account/contract-transaction-log` | GET | — | currency, baseCoin, type, startTime, endTime, limit, cursor | — |
| Set Margin Mode | `/v5/account/set-margin-mode` | POST | setMarginMode | — | — |
| Set MMP | `/v5/account/mmp-modify` | POST | baseCoin, window, frozenPeriod, qtyLimit, deltaLimit | — | option |
| Reset MMP | `/v5/account/mmp-reset` | POST | baseCoin | — | option |
| MMP State | `/v5/account/mmp-state` | GET | baseCoin | — | option |
| Account Instruments Info | `/v5/account/instruments-info` | GET | category | symbol, limit, cursor | spot, linear, inverse, option |
| DCP Info | `/v5/account/query-dcp-info` | GET | — | — | — |
| SMP Group | `/v5/account/smp-group` | GET | — | — | — |
| Trading Behavior Config | `/v5/account/user-setting-config` | GET | — | — | — |
| Transferable Amount | `/v5/account/withdrawal` | GET | coinName | — | — |
| Manual Borrow | `/v5/account/borrow` | POST | coin, amount | — | — |
| Manual Repay | `/v5/account/repay` | POST | — | coin, amount, repaymentType | — |
| No-Convert Repay | `/v5/account/no-convert-repay` | POST | coin | amount, repaymentType | — |
| Quick Repay | `/v5/account/quick-repayment` | POST | — | coin | — |
| Batch Set Collateral | `/v5/account/set-collateral-switch-batch` | POST | request[] | — | — |
| Set Spot Hedging | `/v5/account/set-hedging-mode` | POST | setHedgingMode | — | spot |
| Set Price Limit Action | `/v5/account/set-limit-px-action` | POST | category, modifyEnable | — | linear, inverse |
| Set Delta Neutral Mode | `/v5/account/set-delta-mode` | POST | deltaHedgeMode | — | option |
| Apply Demo Funds | `/v5/account/demo-apply-money` | POST | — | adjustType, utaDemoApplyMoney | — |
| Option Asset Info | `/v5/account/option-asset-info` | GET | — | — | option |
| Pay Info | `/v5/account/pay-info` | GET | — | coin | — |
| Trade Info For Analysis | `/v5/account/trade-info-for-analysis` | GET | — | symbol | startTime, endTime |

### Asset (authentication required)

| Endpoint | Path | Method | Required Params | Optional Params | Categories |
|----------|------|--------|----------------|-----------------|------------|
| Funding History | `/v5/asset/fundinghistory` | GET | — | coin, startTime, endTime, limit, cursor | — |
| Coin Exchange Record | `/v5/asset/exchange/order-record` | GET | — | fromCoin, toCoin, limit, cursor | — |
| Delivery Record | `/v5/asset/delivery-record` | GET | category | symbol, expDate, limit, cursor | linear, inverse, option |
| USDC Settlement Record | `/v5/asset/settlement-record` | GET | category | symbol, limit, cursor | linear |
| Internal Transfer Record | `/v5/asset/transfer/query-inter-transfer-list` | GET | — | transferId, coin, status, startTime, endTime, limit, cursor | — |
| Spot Asset | `/v5/asset/transfer/query-asset-info` | GET | accountType | coin | — |
| All Balances | `/v5/asset/transfer/query-account-coins-balance` | GET | accountType | memberId, coin, withBonus | — |
| Single Coin Balance | `/v5/asset/transfer/query-account-coin-balance` | GET | accountType, coin | memberId, toAccountType, toMemberId, withBonus | — |
| Transferable Coins | `/v5/asset/transfer/query-transfer-coin-list` | GET | fromAccountType, toAccountType | — | — |
| Internal Transfer | `/v5/asset/transfer/inter-transfer` | POST | transferId, coin, amount, fromAccountType, toAccountType | — | — |
| Sub-account List | `/v5/asset/transfer/query-sub-member-list` | GET | — | — | — |
| Deposit Coins | `/v5/asset/deposit/query-allowed-list` | GET | — | coin, chain, cursor, limit | — |
| Set Deposit Account | `/v5/asset/deposit/deposit-to-account` | POST | accountType | — | — |
| Deposit Record | `/v5/asset/deposit/query-record` | GET | — | coin, startTime, endTime, limit, cursor | — |
| Sub-account Deposit Record | `/v5/asset/deposit/query-sub-member-record` | GET | subMemberId | coin, startTime, endTime, limit, cursor | — |
| Internal Deposit Record | `/v5/asset/deposit/query-internal-record` | GET | — | startTime, endTime, coin, cursor, limit | — |
| Master Deposit Address | `/v5/asset/deposit/query-address` | GET | coin | chainType | — |
| Sub-account Deposit Address | `/v5/asset/deposit/query-sub-member-address` | GET | coin, chainType, subMemberId | — | — |
| Coin Info | `/v5/asset/coin/query-info` | GET | — | coin | — |
| Withdrawal Record | `/v5/asset/withdraw/query-record` | GET | — | withdrawID, coin, withdrawType, startTime, endTime, limit, cursor | — |
| Withdrawable Amount | `/v5/asset/withdraw/withdrawable-amount` | GET | coin | — | — |
| Withdrawal Address List | `/v5/asset/withdraw/query-address` | GET | — | coin, chain, addressType, limit, cursor | — |
| VASP List | `/v5/asset/withdraw/vasp/list` | GET | — | — | — |
| Internal Transfer Record v2 | `/v5/asset/transfer/inter-transfer-list-query` | GET | — | coin, limit | — |
| Small Balance List | `/v5/asset/covert/small-balance-list` | GET | accountType | fromCoin | — |
| Small Balance Quote | `/v5/asset/covert/get-quote` | POST | accountType, fromCoinList, toCoin | — | — |
| Small Balance Convert | `/v5/asset/covert/small-balance-execute` | POST | quoteId | — | — |
| Small Balance History | `/v5/asset/covert/small-balance-history` | GET | — | accountType, quoteId, startTime, endTime, cursor, size | — |
| Exchange Coin List | `/v5/asset/exchange/query-coin-list` | GET | accountType | coin, side | — |
| Exchange Quote | `/v5/asset/exchange/quote-apply` | POST | accountType, fromCoin, toCoin, requestCoin, requestAmount | fromCoinType, toCoinType | — |
| Exchange Execute | `/v5/asset/exchange/convert-execute` | POST | quoteTxId | — | — |
| Exchange Result | `/v5/asset/exchange/convert-result-query` | GET | quoteTxId, accountType | — | — |
| Exchange History | `/v5/asset/exchange/query-convert-history` | GET | — | accountType, index, limit | — |
| Exchange Convert Limit | `/v5/asset/exchange/query-convert-limit` | GET | fromCoin, toCoin, accountType | — | — |
| Exchange Order List | `/v5/asset/exchange/query-order-list` | GET | accountType | index, limit | — |
| Portfolio Margin | `/v5/asset/portfolio-margin` | GET | — | baseCoin | — |
| Total Members Assets | `/v5/asset/total-members-assets` | GET | — | coin | — |

### Spot Margin Trade — Trade Auto Repay (authentication required, Unified account only)

| Endpoint | Path | Method | Required Params | Optional Params | Categories |
|----------|------|--------|----------------|-----------------|------------|
| Get Trade Auto Repay | `/v5/spot-margin-trade/get-trade-auto-repay` | GET | — | — | — |
| Set Trade Auto Repay | `/v5/spot-margin-trade/set-trade-auto-repay` | POST | autoRepay | — | — |

### Spot Margin Trade — Fixed-Rate Borrow (authentication required, Unified account only)

| Endpoint | Path | Method | Required Params | Optional Params | Categories |
|----------|------|--------|----------------|-----------------|------------|
| Fixed-Rate Borrow | `/v5/spot-margin-trade/fixedborrow` | POST | orderCurrency, orderAmount, annualRate, term, repayType, strategyType | — | — |
| Renew Fixed-Rate Borrow | `/v5/spot-margin-trade/fixedborrow-renew` | POST | loanId | qty | — |
| Query Fixed-Rate Borrow Market | `/v5/spot-margin-trade/fixedborrow-order-quote` | GET | orderCurrency, orderBy | term, sort, limit | — |
| Query Fixed-Rate Borrow Orders | `/v5/spot-margin-trade/fixedborrow-order-info` | GET | — | orderId, orderCurrency, state, term, limit, cursor | — |
| Query Fixed-Rate Borrow Contracts | `/v5/spot-margin-trade/fixedborrow-contract-info` | GET | — | orderId, orderCurrency, term, limit, cursor | — |
| Query Fixed-Rate Borrow Penalty Interest | `/v5/spot-margin-trade/fixedborrow-interest-accrued` | GET | — | orderId, orderCurrency, limit, cursor | — |
| Cancel Fixed-Rate Borrow Order | `/v5/spot-margin-trade/fixedborrow-order-cancel` | POST | orderId | — | — |
| Query Borrow Liability | `/v5/spot-margin-trade/liability` | GET | currency | — | — |
| Query Fixed-Rate Available Inventory | `/v5/spot-margin-trade/fixed-available-inventory` | GET | currency, term, annualRate | — | — |

### User (authentication required)

| Endpoint | Path | Method | Required Params | Optional Params | Categories |
|----------|------|--------|----------------|-----------------|------------|
| Sub-account List | `/v5/user/query-sub-members` | GET | — | — | — |
| API Key Info | `/v5/user/query-api` | GET | — | — | — |
| Member Type | `/v5/user/get-member-type` | GET | — | — | — |
| Affiliate User Info | `/v5/user/aff-customer-info` | GET | uid | coin, business | — |
| Affiliate Sub List | `/v5/affiliate/affiliate-sub-list` | GET | — | cursor, size, startDate, endDate, subAffId | — |
| Sub-account List (full) | `/v5/user/submembers` | GET | — | pageSize, nextCursor | — |
| Sub-account All Keys | `/v5/user/sub-apikeys` | GET | subMemberId | limit, cursor | — |
| Escrow Sub-accounts | `/v5/user/escrow_sub_members` | GET | — | pageSize, nextCursor | — |
| Create Demo Account | `/v5/user/create-demo-member` | POST | — | — | — |
| Affiliate User List | `/v5/affiliate/aff-user-list` | GET | — | size, cursor, need365, need30, needDeposit, startDate, endDate | — |
| Referral List | `/v5/user/invitation/referrals` | GET | — | limit, cursor | — |
| Query Referral Code | `/v5/user/invitation/code` | GET | — | — | — |
| Sign Agreement | `/v5/user/agreement` | POST | agree, category | — | — |

### Referral (authentication required; read-only POST queries)

| Endpoint | Path | Method | Required Params | Optional Params | Categories |
|----------|------|--------|----------------|-----------------|------------|
| Referral User Identity Profile | `/v5/referral/user/identity-profile` | POST | — | — | — |
| Referral User Invitations | `/v5/referral/user/invitations` | POST | — | userIdList, startTime, endTime, page, pageSize, friendStatus | — |
| Referral Commission Records | `/v5/referral/commission/records` | POST | — | userIdList, startTime, endTime, page, pageSize, productLine | — |
| Referral Campaign Rewards | `/v5/referral/campaign/rewards` | POST | — | — | — |

### Batch Tax Reports (authentication required)

| Endpoint | Path | Method | Required Params | Optional Params | Categories |
|----------|------|--------|----------------|-----------------|------------|
| Batch Create Tax Reports | `/v5/fht/compliance/tax/private/batch_create` | POST | startTime, endTime, items | sourceInstitution, exportFileType | — |
| Batch Query Tax Reports | `/v5/fht/compliance/tax/private/batch_query` | GET | batchId | — | — |

## Endpoint Notes

### Account Instruments Info (`/v5/account/instruments-info`)

- For `category=linear` or `inverse`, each instrument in `result.list` includes `tags`: `["ST"]` when the symbol has the ST tag, otherwise `[]`. This is a response field, not a request filter; do not assume it is available for spot or option instruments.

### Batch Create Tax Reports (`/v5/fht/compliance/tax/private/batch_create`)

- `startTime` and `endTime` are Unix timestamps in **seconds**. The start must be within the latest **18 months**, and the interval must not exceed **12 months**.
- `items` accepts 1–50 entries by default (configurable), with an expanded limit of 500 by default (configurable). Each item contains string `type` and `number`. Categories such as `TRADE`, `EARN`, and `DEPOSIT&WITHDRAWAL` are examples, not an exhaustive enum.
- If any submitted item has `type=ALL`, expand all export pairs mapped for the current site and ignore the other submitted items. Its required `number` value is ignored (send an empty string); `number=ALL` is invalid unless `type=ALL`. De-duplicate repeated type/number pairs case-insensitively.
- `exportFileType`: `csv|orc` (default `orc`). Use `csv` when requested. `sourceInstitution` is an optional source institution identifier.
- Returns `result.batchId` after the batch and child records are written locally with pending status; downstream big-data requests run asynchronously. Ordinary batches may run concurrently; only an unfinished `ALL` batch is mutually exclusive for the same user.
- Rate limit: **5/s per UID + Path**. Error `10001` covers invalid timestamps/range, empty or oversized item lists, invalid type/number pairs, or no site-mapped export pairs; `10007` unauthenticated user; `400004` an unfinished `ALL` batch already exists; `20001` database write failure. Check `retCode`, not just HTTP status.

### Batch Query Tax Reports (`/v5/fht/compliance/tax/private/batch_query`)

- `batchId` is required, must be non-empty, and must belong to the authenticated user. Rate limit: **20/s per UID + Path**; recommended polling interval: **30 seconds**.
- Returns `result.items[]` with `type`, `number`, `status`, `url`, and `queryId`. Child status: `-1` failed, `0` pending, `1` generating, `2` succeeded. `queryId` is generated when the child task is created and can be present at status `0`.
- `url` is populated only at status `2`; it is a JSON-encoded string containing `Files` (file path list) and `Basepath` (S3 base URL), matching the legacy URL endpoint. Otherwise it is an empty string.
- Errors: `10001` empty `batchId`; `10007` unauthenticated user; `20000` batch not found for this user; `20001` database query failure. Check `retCode`.

### Asset Overview (`/v5/asset/asset-overview`)
- Parameters updated: `category` and `coin` replaced by `accountType`, `memberId`, and `valuationCurrency`.
- **⚠️ `accountType` values are NOT the wallet-balance account types.** This endpoint uses its own naming — do NOT pass `UNIFIED` / `FUND` / `SPOT` / `CONTRACT` here (returns `3401405`). Comma-separated; if omitted, returns all account types.

  | Value | Meaning |
  |-------|---------|
  | `UnifiedTradingAccount` | Unified trading account. Always returned even at zero balance. Contains `CRYPTO` + optionally `STOCKS` categories |
  | `FundingAccount` | Funding account. Always returned even at zero balance |
  | `Earn` | Earn / financial products — has `categories` by product type |
  | `TradingBot` | Trading bot account — has `categories` by product type |
  | `CopyTrading` | Copy trading — has `categories` by product type |
  | `Alpha` | Alpha / Spot on-chain — has `categories` by product type |
  | `Launchpool` | Launchpool |
  | `CryptoLoans` | Fixed-rate crypto loans |
  | `CryptoLoans_legacy` | Legacy crypto loans |
  | `MarginStakedSOL` | Margin staked SOL |
  | `PayLater` | Pay later |
  | `TradFi` | TradFi / MT5 account |
  | `TRY_Savings` | TRY savings |

- `memberId` specifies a sub-account to query. If API key belongs to a sub-account, must match own UID or be omitted (otherwise `3401406`). Parent-account keys may specify any legal sub-account UID.
- `valuationCurrency` defaults to `USD` if not provided. If no market price exists for the requested currency → `3401408`.
- **Which accounts appear in `list[]`**: zero-balance accounts are filtered out, EXCEPT `UnifiedTradingAccount` and `FundingAccount` (always returned) or any account explicitly named in the `accountType` request param. Account types not enabled for the current site are excluded entirely.
- **`categories` vs top-level `coinDetail`** — they are mutually exclusive per account:
  - `UnifiedTradingAccount` → returns `categories` (`CRYPTO`, and `STOCKS` if the user holds DirectStocks; DirectStocks is merged into UTA, **not** returned as its own account type). Coin details live inside each category. **No top-level `coinDetail`.** `extMap` is stripped for UTA.
  - `Earn` / `TradingBot` / `CopyTrading` / `Alpha` → return `categories` where each category is a product-type name.
  - All other account types (`FundingAccount`, `Launchpool`, `CryptoLoans`, …) → return top-level `coinDetail`, no `categories`. `extMap` is included when non-empty.
- In the `STOCKS` category, `coinDetail[].coin` is the **stock symbol** (e.g. `AAPL`, `TSLA`), not a coin ticker.
- Zero-equity categories and zero-equity coins are filtered from the response.
- **`totalEquity` aggregation**: for `CopyTrading` and `TradFi`, negative equity is treated as `0` (it does not reduce the total).
- **Never branch on `retMsg`** — check `retCode == 0`. The spec example shows `retMsg: ""` but the live API returns `"Success"`; the value is not contractual.
- Error codes: `3401405` `accountType` illegal · `3401406` `memberId` not available · `3401407` account status abnormal / asset query failed · `3401408` valuation currency unavailable · `131001` internal invoke error (asset-argus) · `170130` invalid parameter data.

### Trading Behavior Config (`/v5/account/user-setting-config`)
- Response now includes additional fields: `lpaSpot` (spot LPA switch), `lpaPerp` (perpetual LPA switch), `smsef` (spot MNT fee deduction switch), `fmsef` (futures/contract MNT fee deduction switch), `deltaEnable` (delta account mode status).
- `smpType` (SMP / Self-Match Prevention type): `0` unspecified — no SMP (default) | `1` cancel taker (maker stays) | `2` cancel maker (taker stays) | `3` cancel both. Note: `smpGroup` is deprecated and always returns `0`.

### Option Asset Info (`/v5/account/option-asset-info`)
- No parameters required. Returns option asset PNL information grouped by coin, including `totalDelta`, `totalRPL`, `totalUPL`, `assetIM`, `assetMM` per coin.

### Pay Info (`/v5/account/pay-info`)
- Returns repayment (pay) information including collateral details per coin: `availableSize`, `availableValue`, `coinScale`, `borrowSize`, `spotHedgeAmount`, `assetFrozen`.
- If `coin` is not specified, returns all repayment info.

### Trade Info For Analysis (`/v5/account/trade-info-for-analysis`)
- Returns trade analysis data for a given symbol including buy/sell execution statistics, PNL, and daily summary.
- All parameters optional. If `symbol` is not specified, returns aggregated data.
- Response fields include: `symbolRnl`, `netExecQty`, `sumExecValue`, `sumExecQty`, `avgBuyExecPrice`, `sumBuyExecValue`, `sumBuyExecQty`, `sumBuyExecFee`, `sumBuyOrderQty`, `avgSellExecPrice`, `sumSellExecValue`, `sumSellExecQty`, `sumSellExecFee`, `sumSellOrderQty`, `maxMarginVersion`, `baseCoin`, `settleCoin`.

### Portfolio Margin (`/v5/asset/portfolio-margin`)
- Returns portfolio margin information including wallet balance, margin rates, and asset PNL range.
- If `baseCoin` is not specified, returns all base coins.
- Response wallet fields include: `equity`, `cashBalance`, `marginBalance`, `availableBalance`, `totalRPL`, `totalSessionRPL`, `totalSessionUPL`, `accountIM`, `accountMM`, `experienceBalance`, `perpUPL`, `accountMMRate`, `accountIMRate`.

### Total Members Assets (`/v5/asset/total-members-assets`)
- Returns aggregated total assets overview for parent and sub accounts.
- If `coin` is specified, total assets are denominated in that coin.
- Supports parent-sub account query; if `parentUid` exists, uses the parent account UID.

### Get Trade Auto Repay (`/v5/spot-margin-trade/get-trade-auto-repay`)
- Authenticated Unified account; API key read permission required. No parameters; read-only query.
- Returns the saved `result.autoRepay` string: `"0"` disabled, `"1"` enabled. It does not report whether an individual trade triggered repayment. A saved enabled switch has no effect in Isolated mode; trade auto repayment runs only in Cross and Portfolio modes.
- Separate from the scheduled auto repayment settings returned by `get-auto-repay-mode`. Rate limit: **50 requests/s per UID + path**.
- Check `retCode` even on HTTP 200. HTTP errors: `400` invalid request/parameter format, `401` authentication failure, `403` missing read permission/restriction, `404` unavailable endpoint, `429` rate limit.

### Set Trade Auto Repay (`/v5/spot-margin-trade/set-trade-auto-repay`)
- Authenticated Unified account; API key write permission required. Requires a JSON body with string `autoRepay`: `"0"` disable | `"1"` enable; do not send a number or boolean. The setting is disabled by default; this does not make the request field optional. Mainnet requires the standard structured confirmation and human `CONFIRM` for either change.
- When enabled, a coin credited by an eligible spot trade can repay its own flexible-rate liability without asset conversion. The actual amount depends on the trade credit, available balance, and outstanding liability; saving the switch is not evidence of a repayment.
- Runs only in Cross and Portfolio margin modes. Isolated accounts can save the setting, but no trade auto repayment runs while in Isolated mode. This setting is separate from scheduled auto repayment configured through `set-auto-repay-mode`.
- Returns the saved `result.autoRepay` string, not a repaid amount. Top-level `time` is a Unix timestamp in milliseconds. Rate limit: **5 requests/s per UID + path**; the Skill's global POST interval still applies.
- Check `retCode` even on HTTP 200; `34022101` means invalid `autoRepay`. HTTP errors: `400` invalid request/parameter format, `401` authentication failure, `403` missing write permission/restriction, `404` unavailable endpoint, `429` rate limit.

### Manual Repay (`/v5/account/repay`)
- New optional parameter `repaymentType`: `ALL` | `FIXED` | `FLEXIBLE` (default `FLEXIBLE`).
  - `ALL`: Repay all liabilities (both fixed-rate and flexible-rate)
  - `FIXED`: Repay fixed-rate liabilities only
  - `FLEXIBLE`: Repay flexible-rate (variable-rate) liabilities only
- When neither `coin` nor `amount` is provided, `repaymentType` must be `ALL`.

### No-Convert Repay (`/v5/account/no-convert-repay`)
- New optional parameter `repaymentType`: `ALL` | `FIXED` | `FLEXIBLE` (default `FLEXIBLE`).
  - `ALL`: Repay all liabilities (both fixed-rate and flexible-rate)
  - `FIXED`: Repay fixed-rate liabilities only
  - `FLEXIBLE`: Repay flexible-rate (variable-rate) liabilities only
- When neither `coin` nor `amount` is provided, `repaymentType` must be `ALL`.

### Quick Repay (`/v5/account/quick-repayment`)
- Error code `182120`: Please use the repay and no-convert-repay API instead.

### Fixed-Rate Borrow (`/v5/spot-margin-trade/fixedborrow`)
- Creates a fixed-rate borrow order. Unified account only.
- `orderCurrency`: Coin name (e.g. `USDT`, `BTC`). `orderAmount`: Borrow amount. `annualRate`: Max acceptable annual rate (e.g. `0.02`).
- `term`: `7` | `14` | `30` | `90` | `180` (days).
- `repayType`: `1` (auto-repay at maturity) | `2` (convert to flexible-rate loan at maturity).
- `strategyType`: `PARTIAL` (partial fill allowed) | `FULL` (fill or kill).

### Renew Fixed-Rate Borrow (`/v5/spot-margin-trade/fixedborrow-renew`)
- Renews (extends) an existing fixed-rate borrow contract.
- `loanId` (required): The contract ID to renew. `qty` (optional): Renewal amount; if omitted, uses full prepayment amount.

### Query Fixed-Rate Borrow Market (`/v5/spot-margin-trade/fixedborrow-order-quote`)
- Queries the fixed-rate lending supply order book.
- `orderCurrency` (required): Coin name. `orderBy` (required): `apy` | `term` | `quantity`.
- `sort`: `0` (ascending, default) | `1` (descending). `limit`: 1-100, default `10`.

### Query Fixed-Rate Borrow Orders (`/v5/spot-margin-trade/fixedborrow-order-info`)
- Queries fixed-rate borrow order history.
- `state`: `1` (matching) | `2` (partially filled & cancelled) | `3` (fully filled) | `4` (cancelled).
- Supports cursor-based pagination. `limit`: 1-100, default `10`.

### Query Fixed-Rate Borrow Contracts (`/v5/spot-margin-trade/fixedborrow-contract-info`)
- Queries matched fixed-rate loan contract details including principal, interest, and status.
- Supports cursor-based pagination. `limit`: 1-100, default `10`.

### Query Fixed-Rate Borrow Penalty Interest (`/v5/spot-margin-trade/fixedborrow-interest-accrued`)
- Authenticated Unified account; API key read permission required. Read-only query; querying does not charge interest.
- Without `cursor`, queries the latest 30 days, ordered by creation time descending and then record ID descending. Returns `result.list` and `result.nextPageCursor`; an empty cursor ends pagination. Pass the opaque cursor unchanged, URL-encoded, on the next request.
- `limit` is a string: `"1"`–`"100"` (default `"10"`). `orderCurrency` filters a single borrow coin.
- Records contain string `refId`, `currency`, `orderId`, `loanAmt`, `interest`, `interestRate`, and `ts`. `refId` identifies the penalty detail; `orderId` is the borrow order ID, not a contract match ID. `loanAmt` is the outstanding principal used for that penalty period, and `interest` is the actual penalty already deducted by UTA Engine. Preserve amounts/rates as strings; do not infer actual deductions by recalculating from the rate.
- `interestRate` is the annual contract rate multiplied by the penalty multiplier; no default multiplier is established here. `ts` is a string Unix timestamp in **milliseconds**; top-level `time` is also milliseconds.
- Rate limit: **5 requests/s per UID + path**. Check `retCode` even on HTTP 200. HTTP errors: `400` invalid request/parameter format, `401` authentication failure, `403` missing read permission/restriction, `404` unavailable endpoint, `429` rate limit. No endpoint-specific numeric business errors are established by this spec.

### Cancel Fixed-Rate Borrow Order (`/v5/spot-margin-trade/fixedborrow-order-cancel`)
- Authenticated Unified account; API key write permission required. The order must belong to the caller, exist, and be in a cancellable state.
- Requires a JSON body with non-empty borrow-order `orderId`; do not substitute a contract match ID or renewal `loanId`. This is a write operation: Mainnet requires the standard structured confirmation and human `CONFIRM`.
- `retCode=0` means the cancellation request was accepted. `result` is `{}` and has no status field. Query `/v5/spot-margin-trade/fixedborrow-order-info` afterward to confirm the final state; do not report cancellation as completed from the acceptance response alone. Cancellation does not repay an already matched loan or reverse previously deducted penalty interest.
- Rate limit: **1 request/s per UID + path**; wait at least one second between cancellation requests, overriding the generic 300 ms POST interval. HTTP errors: `400` invalid request/parameter format, `401` authentication failure, `403` missing write permission/restriction, `404` unavailable endpoint, `429` rate limit. Check non-zero `retCode` on HTTP 200; do not invent endpoint-specific business codes.

### Query Borrow Liability (`/v5/spot-margin-trade/liability`)
- Returns borrow liability breakdown: total, fixed-rate, flexible-rate, spot, and derivatives borrow amounts.
- `currency` (required): Coin name (e.g. `USDT`). Unified account only.

### Query Fixed-Rate Available Inventory (`/v5/spot-margin-trade/fixed-available-inventory`)
- Queries available inventory for fixed-rate borrowing by (`currency`, `term`, `annualRate`). Unified account only.
- `currency` (required): Uppercase coin name (e.g. `USDT`, `BTC`). Only coins supported by pledge (fixed-rate) borrowing are allowed.
- `term` (required): Loan term in days: `7` | `14` | `30` | `90` | `180`.
- `annualRate` (required): Annual interest rate (e.g. `0.02` = 2%).
- Available inventory = min(market supply + finance trial (50M), UTA user remaining borrow limit). Precision: borrow precision, rounded down.
- Response fields: `currency`, `term`, `annualRate`, `availableInventory`, `updateTime` (Unix seconds).
- Error codes: `34022001` system error, `34022008` invalid parameters / blank currency, `34022039` unsupported business type.

### Wallet Balance (`/v5/account/wallet-balance`)
- Response coin-level field `colRes` (platform-level collateral restriction): `-1` not applicable, `0` normal, `1` restricted (reaching platform limit), `2` fully restricted (at platform limit).

### Set Collateral (`/v5/account/set-collateral-switch`) & Batch Set Collateral (`/v5/account/set-collateral-switch-batch`)
- Error `182011`: "The {coins} collateral amount has reached the platform limit." Enable collateral for another asset, or transfer another supported asset in as collateral.
- Error `182012`: collateral services are currently unavailable in the user's region due to regulatory requirements. This is a **region restriction, not a parameter problem** — do not retry with different params, and tell the user the service is unavailable in their region.

### Sub-account List (full) (`/v5/user/submembers`)
- Cursor pagination: `pageSize` default and max are both `100` (auto-set to 100 if omitted or ≤ 0; error if > 100). First request: omit `nextCursor` or pass `0`.
- **⚠️ Decide whether to keep paging by `nextCursor` only — never by the length of `subMembers`.** `nextCursor` is computed from the record count fetched from the database *before* the type=4 tag filter is applied, so a page can come back with fewer than `pageSize` entries, or even an **empty `subMembers` array**, while `nextCursor` is still non-zero. Stop only when `nextCursor == 0`. Treating an empty array as "last page" will silently truncate the sub-account list.
- Returned types: `1` / `4` / `6` / `14` / `15` / `16` (see `memberType` in Enums). Other relationship types are excluded.
- Type `4` (copy trading leader) is only returned when the account carries at least one of the tags `copytrade_upgrade` / `copytrade_mt5` / `UTA` / `enrolled_series_game` / `UTA_INVERSE`; otherwise it is filtered out. For type `4`, `username` may be empty (these accounts usually have no login name).
- `accountMode` is derived from member tags, checked in order: `UTA_PRO` + `UTA_INVERSE` → `6` (UTA 2.0 Pro); `UTA_INVERSE` → `5` (UTA 2.0); `UTA_PRO` → `4` (UTA 1.0 Pro); `UTA` → `3` (UTA 1.0); `UNIFIED` → `7` (Unified); otherwise → `1` (Classic).
- First page also includes entrust trading team sub-accounts, followed by regular sub-accounts ordered by relation ID.
- Requires a master-account API key.

### Affiliate User Info (`/v5/user/aff-customer-info`)
- `business` filter: `1` Derivatives, `2` Spot, `3` ByFi, `4` USDC, `5` Options.
- Response includes 30-day and 365-day volumes, deposit amounts, VIP level, KYC level, TradFi volume, and commission breakdown by coin.

### Affiliate Sub List (`/v5/affiliate/affiliate-sub-list`)
- Query sub-affiliates with optional commission date range (`startDate`/`endDate` in YYYY-MM-DD format).
- `size`: 0-100 (0 = all, up to 100). Rate limit: 10 req/s. Requires Master UID with affiliate permission.

### Query Referral Code (`/v5/user/invitation/code`)
- No request parameters — the user identity is taken from the API Key. Sub-accounts automatically return the parent account's referral codes.
- Only active referral codes are returned (`started_at` < now < `expired_at`).
- Response `referralCodes[]` items: `referralCode`, `referralLink` (built as `https://{domain}/{lang}/invite/?ref={referralCode}`, varying by site and language), and `scene` (`1` Affiliate, `2` Friend).
- Rate limit: 10 req / 5s. Results are cached ~600s server-side. Error `10005` Permission denied; `141002` server error.

### Referral Queries — Authentication, Limits, and Errors
- All four `/v5/referral/*` endpoints query the authenticated user's context. Use V5 signed POST headers (`X-BAPI-API-KEY`, `X-BAPI-TIMESTAMP`, `X-BAPI-SIGN`; optional `X-BAPI-RECV-WINDOW`, default `5000` ms) and sign the exact JSON body. Identity Profile and Campaign Rewards accept an empty object and no caller user ID or site selector.
- The spec derives routes and limits from local service/Proto definitions. Request and response property names use the Proto's explicit camelCase JSON names, including embedded campaign V2 JSON. Dedicated official V5 endpoint pages, live availability, actual gateway serialization, and int64/enum encodings remain unverified; acceptance of legacy snake_case aliases is unverified. Use the documented casing, do not invent aliases, and do not coerce large IDs through floating-point numbers.
- Declared rate limits for each endpoint: **5/s per UID + Path**, **100/s per Path**; production enforcement is unverified.
- Identity Profile, Invitations, and Commission Records report `10005` when user identity is unavailable and `10016` on upstream failure. Inspect transport status, gateway errors, and the business code together; the final HTTP error mapping is not confirmed. In particular, a preset `retCode=0` must not hide a transport or gateway error.
- Campaign Rewards can fail when identity, required configuration, tasks, site rules, or JSON encoding fails; its error body/status are unverified, so do not invent endpoint-specific numeric errors. A reward-assembly failure skips that task while retaining the campaign and other tasks.

### Referral User Identity Profile (`/v5/referral/user/identity-profile`)
- Returns `isAffiliate`, `isM1`, `inviterAffiliateId`, `inviterAffiliateUserId`, `inviterUserId`, and optional `commissionInfo`. `inviterAffiliateId` is the affiliate ID; `inviterAffiliateUserId` and `inviterUserId` are currently **0/1 relationship indicators**, not the related users' actual IDs. If the user is an affiliate, M1 inviter status is not queried; affiliate direct-customer and invited-user relationships are queried independently. Missing relationship records are not system errors; absent relationships have value `0`.
- `commissionInfo` is populated only when an M1 inviter record matches the authenticated user and the commission query succeeds. It can contain string amounts/rates (`totalCommission`, `yesterdayCommission`, `walletBalance`, `qualifiedFriendsQuarterTotalTradeVolume`, `commissionRate`), friend counts (`totalFriends`, `qualifiedFriends`, `curQuarterActiveFriendsCount`, `lastQuarterQualifiedFriendsCount`), and status fields.
- `degradeType`: `0` unknown/not downgraded, `1` active-invitee-count downgrade, `2` invitee-trading-volume downgrade. `upgradeUnifiedAccount`: `0` unknown, `1` upgraded, `2` upgrading, `3` not upgraded. `withdrawalSwitch`: `1` enabled, `2` disabled; `0` can be an unset default. `hasOldReferral` has no verified enum restriction.
- The dedicated `commissionInfo` conversion copies all 13 fields from the source commission result. `withdrawalSwitch` and `lastQuarterQualifiedFriendsCount` can still be `0` when their source values are `0`; they are not omitted by this conversion. `curQuarterActiveFriendsCount` is populated at the source only when degradation information is obtained during a warning period. Do not treat missing/default data as a confirmed account setting.

### Referral User Invitations (`/v5/referral/user/invitations`)
- All body fields are optional. `userIdList` defaults to `[]` (no invitee-ID filter). `page` defaults to `1` and `0` becomes `1`; `pageSize` defaults to `10`, with `0` or values greater than `200` reset to `10`. Both pagination fields are unsigned 32-bit integers (`0`–`4294967295`); prefer page sizes `1`–`200`.
- `startTime` / `endTime` use `YYYY-MM-DD HH:mm:ss`; invalid or empty values become downstream `0`. The final search window cannot be inferred from this API layer alone.
- `friendStatus` / response `userStatus`: `0` FRIEND_STATUS_UNKNOWN, `1` SIGN_UP, `2` HAS_FTD, `3` HAS_FTT, `4` QUALIFIED, `5` NOT_QUALIFIED, `6` HistoryInvitation, `7` BoostInProgress, `8` BoostQUALIFIED, `9` BoostFailed, `10` BoostSIGNUP.
- The documented response uses `retCode`, `retMsg`, and `result.records` / `result.total`. Records contain `userIdMask`, `signTime`, `userStatus`, `totalCommission`, `userId`, `taskProgress`, `notShowCommission`, and `totalBaseRewards`. `totalCommission` is formatted to at most eight decimal places; invalid source amounts cause an error, not a zero balance. Actual gateway serialization and int64/enum encoding remain unverified; do not assume an undocumented timestamp unit for `signTime`.
- `userId` is currently an unencrypted decimal invitee UID, with `userIdMask` supplied separately. Its public display policy remains unconfirmed: default to displaying only `userIdMask`, omit the ID if a masked value is unavailable, and do not output the raw `userId` in conversation, logs, or exports.
- `notShowCommission=true` applies to some new EU-site invitees and non-Boost JPN-site invitees; the Boost branch retains the default `false`. Honor this flag; if it is absent or not a boolean, hide the associated commission information rather than guessing the policy. `totalBaseRewards` is not populated by this endpoint and remains an empty string; its gateway JSON presence is unverified, so do not report it as actual earned rewards.

### Referral Commission Records (`/v5/referral/commission/records`)
- A JSON request body is required, but every property is optional; `{}` is valid for default filters. An empty `userIdList` applies no invitee filter. `page` defaults to `1` (`0` becomes `1`); `pageSize` defaults to `10`, with `0` or values greater than `200` reset to `10`. Prefer `1`–`200` records per page.
- `startTime` / `endTime` use `YYYY-MM-DD HH:mm:ss`; an invalid value is passed downstream as an empty string, whose interpretation is unverified. There is no implemented default past-week range or start-before-end validation; validate user-supplied dates locally before querying.
- `productLine` / response `businessUnit`: `0` unknown, `1` spot, `2` contracts, `3` options, `4` USDC perpetual, `6` TradeFi, `9` Alpha. The request value is forwarded unchanged; unrecognized downstream product lines map to response `0`.
- Returns `result.records` and `result.total`. Each record has masked invitee `userId`, `paymentTime` in **Unix seconds**, string `rate`, `businessUnit`, `commissionOriginCoin`, string `commissionOriginAmount` / `commissionUsdtAmount`, and `commissionStatus`: `0` unknown, `1` awaiting credit, `2` settled. Unrecognized downstream statuses map to `0`.
- `isBoostM2` is defined in the Proto but is not explicitly populated by the current logic; its JSON presence depends on gateway serialization. Do not infer Boost status from a missing/default value.

### Referral Campaign Rewards (`/v5/referral/campaign/rewards`)
- No parameters. Returns independent current-site `rebateRule` configuration and `tasks`, ordered by active `base`, `fiat`, then `earn` campaigns. The response envelope, `rebateRule`, and embedded JSON use camelCase. Each `tasks[]` item is a **JSON string** containing `schemaVersion=2`, `source` (`base|fiat|earn`), `campaignId`, and `tasks`; `campaignId` is a configuration ID, not a personal reward record.
- Each decoded task has `id`, numeric `awardType`, `ruleTitle`, `ruleDescription`, `ruleParam`, `taskAwards`, and `m1Awards`. The three rule arrays correspond element by element for valid English rules, can contain empty strings, and are `null` when there are no valid rules. Configured tasks and found one-hop M1/M2 related tasks appear as separate task entries, without an origin flag. A campaign may retain an empty tasks array after missing details or assembly failures.
- `awardType`: `0` UNKNOWN, `1` CASH_CARD, `2` SERVICE_CASH_CARD, `3` TRADING_FEE_DISCOUNT_CARD, `4` TASK, `5` BYFI_INTEREST, `6` SPOT_AIR_DROP, `7` VIP_EXPERIENCE_CARD, `8` VOTES_CARD, `9` TRADING_VOUCHER, `10` REWARD, `11` NFT_AIR_DROP, `12` LOSS_COVER_VOUCHER, `13` POSITION_AIR_DROP, `14` APR_BOOSTER, `15` NFT_FREE_MINT_CARD, `16` AWARD_TYPE_COUPON_CODE, `17` CREDIT, `18` CARD_SKIN, `19` CASH_VOUCHER, `95` BENEFIT_PKG, `96` EMPTY_PACK, `97` POINTS, `98` TRIGGER, `99` OTHERS, `100` REWARD_PACKET. Details are not currently assembled for `95` or `97`; `100` uses reward packets, and other values use regular rewards when the reward ID is positive.
- Award entries contain `id`, `name`, `type`, `productLine`, `startTime`, and `endTime`. Reward packets use `type=Packet`, names such as `UP TO <value_usd>` / `EARN <value_usd>`, empty `productLine` / `startTime`, and any available packet end time. Regular rewards use English display fields. Available times are UTC RFC3339; missing times are empty strings. `taskAwards` / `m1Awards` default to `[]`; M1 rewards include only successfully parsed referral reward configurations.
- `rebateRule` contains `depositAmount`, `tradeAmount`, `rebateRatioRules`, and `rebateDurationDays`. Each tier rule has `rebateRatio` (`0`–`100`), `referralCount`, `hasTradeCondition`, and `tradeAmountCondition`. Threshold currency and precision are unverified. `tradefiDepositAmount` / `tradefiTradeAmount` are not set by the current builder; default `0` is not a confirmed threshold. Rules may be returned without a campaign and do not establish the user's matching tier.
- This endpoint does not return personal task progress, reward claims, or payouts; legacy `records`, `siteDetail`, and legacy task fields are not part of this structure. A configured award or numeric award type does not establish that a reward has been earned or claimed.

### Set Margin Mode (`/v5/account/set-margin-mode`)
- Error code `3200425`: Cannot switch to Portfolio Margin (PM) mode while holding an Event Futures position. Close the position before switching.

### API Key Permissions
- 15 permission categories: ContractTrade, Spot, Wallet, Options, Derivatives, CopyTrading, BlockTrade, Exchange, NFT, Affiliate, Earn, FiatP2P, FiatBitPay, FiatConvertBroker, Compliance.
- Read-Write API keys cannot add or delete FiatP2P, FiatBitPay, and FiatConvertBroker permissions.
- `permissions.FiatBitPay` supports the exact value `FaitPayOrder` for Bybit Pay Orders. Eligible **normal sub-accounts (`type=1`)** under a master account on the Bybit Pay UID allowlist can now configure it only with **`readOnly=1`**. Requests containing `FaitPayOrder` are rejected unless `readOnly=1`; neither new nor existing keys receive this permission by default. Pay endpoints still apply their own eligibility checks.
- For eligible sub-account keys, `permissions.FiatBitPay` is optional: `["FaitPayOrder"]` grants it when creating or updating a key; `[]` revokes it on update. When updating permissions, explicitly include the other categories and values to retain them. Authenticated key queries return `["FaitPayOrder"]` when granted; sub-key list and update responses can leave the field empty or omit it when ungranted/revoked. Changing a key's permissions is still a **write operation**, even when the target key is read-only, and follows Mainnet confirmation rules. This is permission documentation; no Pay operation endpoint is added to this Skill.
- `permissions.Compliance` is an array whose only supported value is `ComplianceAppeal`, for querying TM Onchain appeal status and submitting related materials. API key queries return `["ComplianceAppeal"]` when granted and `[]` when not granted; permission-update responses also return `[]` after revocation.
- `ComplianceAppeal` is available only to main-site master accounts with read-write API keys (`readOnly=0`). Sub-accounts, other sites, OAuth keys, and TaxAPI keys are not supported. It is not granted by default, and existing keys do not receive it automatically.
- `permissions.Compliance` is optional when updating permissions. Set it to `["ComplianceAppeal"]` to grant or `[]` to revoke. When updating other permission categories, include its existing value to retain this permission.
- A read-only key cannot contain `ComplianceAppeal`; clear this category when switching to `readOnly=1`. Permission changes are write operations and follow the Skill's Mainnet confirmation rules.

## Enums

- **accountType**: `UNIFIED` | `FUND` | `SPOT` | `CONTRACT` | `INVESTMENT` | `OPTION`
- **collateralSwitch**: `ON` | `OFF`
- **frozen** (sub account): `0` (unfreeze) | `1` (freeze)
- **memberType** (sub account, response field — the value set differs by endpoint):
  - `/v5/user/submembers`: `1` (normal) | `4` (copy trading leader, only when tagged — see Endpoint Notes) | `6` (custodial) | `14` (general AI) | `15` (Bycustody) | `16` (Bybit AI)
  - `/v5/user/query-sub-members`: `1` (normal) | `2` (demo) | `6` (custodial)
- **repaymentType**: `ALL` | `FIXED` | `FLEXIBLE` (default `FLEXIBLE`)
