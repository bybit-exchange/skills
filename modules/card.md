# Module: Bybit Card

> This module is loaded on-demand by the Bybit Trading Skill. Authentication required.

## Scenario: Bybit Card

User might say: "card transactions", "card spending history", "check my card payments", "query card records", "list my cards", "show my card limits"

Card list and limit queries use authenticated **read-only POST** requests. They do not change card state or limits and require no write-operation confirmation on either environment.

---

## API Reference

### Card (authentication required)

| Endpoint | Path | Method | Required Params | Optional Params |
|----------|------|--------|----------------|-----------------|
| Query Asset Records | `/v5/card/transaction/query-asset-records` | POST | — | statusCode, limit, page, pan4, createBeginTime, createEndTime, merchName, type, txnId, cardToken, orderNo |
| Card List | `/v5/card/list` | POST | — | includeFinalCards |
| Card Limits | `/v5/card/limit/get` | POST | cardId | — |

## Endpoint Notes

### Card List / Limits — Authentication and Responses

- Both require `X-BAPI-API-KEY`, `X-BAPI-SIGN`, `X-BAPI-TIMESTAMP`, and `X-BAPI-RECV-WINDOW` (default `5000`). Use the standard POST signature over timestamp + API key + receive window + the **exact JSON body sent**, with lowercase hexadecimal HMAC-SHA256. For a default card-list query, send and sign `{}` consistently. The gateway supplies user identity; do not send `userId` or `memberid`.
- Check `retCode` even on HTTP 200: `0` means success; a nonzero code is a business failure and `result` may be null. Global exception responses may omit `retExtInfo` and `time`; their absence alone is not a malformed response. Timestamp fields use Unix milliseconds. The gateway applies a business limiter, but no numeric rate limit is specified.

### Card List (`/v5/card/list`)

- The JSON body is optional: omission, `{}`, or null uses the default selection. `includeFinalCards` is an optional boolean/null (default `false`); omitted, false, or null selects non-final cards **and cards whose processing status is PROCESSING**. True also includes cancelled and disabled cards. Do not send a string boolean.
- No pagination inputs exist. Success `result` contains `pageNo=1`, `totalPage=1`, `pageSize`, `totalCount`, and `data[]`; no matching cards means `retCode=0` with `data=[]`, not an error. `cardId` is a nullable string identifier; use a nonblank returned value for the limit query without converting it to a Number.
- Card details include `cardProductCode` / `productId`, `cardHolderName`, `cardType`, `cardCurrency`, `cardExpireDate` (`MM/yy`), `countryAlpha3`, `cardActivateTime`, `createTime`, `supportedCurrencyList`, `allowOnlineTransaction`, and `allowAtmWithdrawal`. Null means unavailable, not false. `isGooglePayAvailable` / `isApplePayAvailable` describe product support; missing product configuration returns false for both, which does not prove wallet enrollment or removal.
- `shippingInfo` contains delivery status, provider (`delvProvider`), `trackingNo`, `shipmentTime`, `shippingStatus`, `shippingStatusDetail`, `trackingUrl`, `allowToChangeAddress`, and `deliverReminderCode`. Virtual cards return null; physical-card delivery fields can also be null. The query does not change an address. Full card number, CVV, PIN, card token, and delivery address are excluded. Follow the existing display rule: hide `pan6`; identify cards using `pan4`, without exposing the prefix in `maskedCardNumber`.
- `cardType`: `1` virtual | `2` physical | `null` unavailable. Card-list **`status`**: `0` undefined | `1` inactive | `2` active | `3` frozen | `4` blocked | `5` cancelled | `6` disabled | `7` created | `null` unavailable. Only cancelled and disabled are final states. These meanings differ from transaction-record `status` below.
- `subStatus` (nullable integer) preserves the full card substatus values:
  - `0` undefined; `100` inactive; `200` active; `201` active with user-reported damage.
  - `300` frozen; `301` PIN attempt limit exceeded; `302` risk control; `303` billing address missing.
  - `401` blocked by risk control; `402` issuer; `403` administrator; `404` PIN attempt limit; `405` AML checks; `406` permanently blocked; `407` enhanced due diligence questionnaire expired; `408` enhanced due diligence reply expired; `409` compliance remediation; `410` India's GST compliance remediation; `411` identity verification information changed; `412` temporarily blocked by customer service; `413` permanently blocked by customer service; `414` customer service banned the account; `415` negative balance; `416` risk control for AML checks.
  - `501` cancelled by user; `502` incorrect address; `503` administrator; `504` compliance remediation; `505` India's GST compliance remediation; `506` suspend substatus; `507` without notification.
  - `601` disabled because expired; `602` stolen; `603` lost; `604` damaged; `605` card information compromised; `700` created; `null` unavailable.

### Card Limits (`/v5/card/limit/get`)

- Requires a JSON body with nonblank string `cardId` belonging to the authenticated user. Obtain it from Card List; missing, null, empty, or whitespace-only values return `913110000` (`cardId cannot be blank`). A nonexistent card and another user's card both return `913110400` (`CARD NOT EXISTS`); do not infer ownership from that error.
- Success `result.limitItems[]` varies with the user, product, card type, and limit profile. `itemType`: `SPENDING` card spending | `ATM_WITHDRAW` ATM withdrawal; internal categories retain string values, including `"3"` total cash, `"4"` non-payment cash spending, and `"5"` QR Pay. Other strings and null are permitted; do not treat this as a closed enum.
- All amount fields are **JSON numbers or null**, preserving the backend Double contract as an exception to string amount conventions, and use the item's nullable `baseFiat`. Preserve null as unavailable and do not assume USD when the currency is missing. Fields: `singleAllowed`, `singleCustomLimit`, `dailyUsed`, `dailyAllowed`, `dailyCustomLimit`, `monthlyUsed`, `monthlyAllowed`, `monthlyCustomLimit`, `yearlyUsed`, `yearlyAllowed`, `lifeTimeUsed`, `lifeTimeAllowed`. Distinguish system limits, custom limits, and usage; do not invent undocumented remaining-limit calculations.
- Empty `limitItems=[]` means no limit data returned and does **not** establish unlimited spending or withdrawal. This query does not change limits or initiate a payment/ATM withdrawal.

### Query Asset Records (`/v5/card/transaction/query-asset-records`)

**Request parameters:**

| Param | Type | Description |
|-------|------|-------------|
| statusCode | string | `0` Pending, `1` Cleared, `2` Declined |
| limit | integer | Items per page, 1–500 (default `100`) |
| page | integer | Page number, min 1 (default `1`) |
| pan4 | string | Last 2/4 digits of card number for filtering |
| createBeginTime | integer | Start time (Unix ms timestamp) |
| createEndTime | integer | End time (Unix ms timestamp) |
| merchName | string | Merchant name (fuzzy search) |
| type | string | `SIDE_QUERY_AUTH` (Authorization), `SIDE_QUERY_FINANCIAL` (Clearing), `SIDE_QUERY_REFUND` (Refund) |
| txnId | string | Transaction ID (exact match) |
| cardToken | string | Card token identifying a specific card |
| orderNo | string | Order number (exact match) |

**Status fields — 三个不同含义，不要混淆：**

| 字段 | 位置 | 含义 |
|------|------|------|
| `statusCode` | 请求参数 | 筛选条件：`0` Pending, `1` Cleared, `2` Declined |
| `tradeStatus` | 响应字段 | 交易进度：`0` In_Progress, `1` Completed, `2` Declined, `3` Reversal |
| `status` | 响应字段 | 订单状态：`-1` Init, `0` Pending, `1` Success, `2` Fail |

> `statusCode` 用于请求过滤，`tradeStatus` 反映交易在卡网络中的进度，`status` 反映 Bybit 系统内部的订单处理状态。两个响应字段可能同时出现在同一条记录中。

**Response display rules:**
- `uid`: **隐藏，不展示给用户** — 内部标识，存在身份关联风险
- `pan6`: **隐藏，不展示给用户** — 卡 BIN 号段暴露发卡行信息，用户辨认卡片仅需 `pan4`（尾号）

**Response `side` enum:** `1` Authorization, `2` Auth Reversal, `3` Transaction, `4` Refund (unDeduct), `5` Refund, `6` Chargeback, `7` Transaction (Direct), `8` Refund Reversal, `9` Chargeback Reversal, `10` Refund Request, `11` Refund Reversal Request, `12` Chargeback Fee, `13` ATM Withdrawal

## Scenario: Inspect Cards and Limits

For "list my cards", send authenticated `POST /v5/card/list` with `{}`; use `{"includeFinalCards":true}` only when the user requests final cards too. After `retCode=0`, report each card by last digits, type, state, and available delivery/product information, preserving unknown values. For "show my card limits", use the selected card's nonblank string `cardId` in `POST /v5/card/limit/get` with `{"cardId":"<returned-card-id>"}`. If multiple cards match, ask which card; do not invent an ID. Report amounts by returned currency/category and distinguish limits from usage. Both are read-only queries and need no `CONFIRM`.

## Error Codes — Card List and Limits

- `913100000` (`SYSTEM ERROR`): request binding failed or a system exception occurred; applies to both new queries.
- `913110000` (`PARAM ERROR`): invalid request parameter, including blank `cardId` for Card Limits.
- `913110400` (`CARD NOT EXISTS`): card absent or not owned by the authenticated user, for Card Limits.
