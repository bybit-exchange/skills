# Module: Derivatives Trading

> This module is loaded on-demand by the Bybit Trading Skill. Authentication required.

## Scenario: Derivatives Trading

User might say: "Open a BTC long with 10x leverage", "Close position", "Set take profit at 90000"

**Pre-trade preparation**
```bash
# 1. Check current account mode
GET /v5/account/info
# Returns marginMode: REGULAR_MARGIN / ISOLATED_MARGIN / PORTFOLIO_MARGIN

# 2. Check position mode (MUST do before any write operation)
GET /v5/position/list?category=linear&symbol=BTCUSDT
# Response positionIdx: 0 → one-way mode, 1 or 2 → hedge mode
# One-way: use positionIdx=0 for all orders
# Hedge: use positionIdx=1 (Buy/Long), positionIdx=2 (Sell/Short)

# 2b. (Optional) Switch position mode — only if user explicitly requests
POST /v5/position/switch-mode
{"category":"linear","coin":"USDT","mode":0}   # 0=one-way, 3=hedge
# retCode=0 → switched successfully
# retCode=110025 → already in target mode
# retCode=110026 → cannot switch while holding positions or active orders

# 3. Check account balance BEFORE placing order
GET /v5/account/wallet-balance?accountType=UNIFIED
# Read totalAvailableBalance / availableToWithdraw
# If estimated margin required > availableBalance → warn user: insufficient balance

# 4. Set leverage (buy and sell leverage must match)
POST /v5/position/set-leverage
{"category":"linear","symbol":"BTCUSDT","buyLeverage":"10","sellLeverage":"10"}
```

> **Position mode check**: Always query position mode via `/v5/position/list` before placing the first order in a session. Cache the result (one-way vs hedge) and use the correct `positionIdx` for all subsequent orders. One-way mode: `positionIdx=0`. Hedge mode: `positionIdx=1` (long), `positionIdx=2` (short). Never call switch-mode to "detect" — it changes state.

> **Large Order Risk Warning**: Before placing any order, estimate the notional value = qty × current_price / leverage. If the notional value exceeds $1,000,000 USD (or the required margin exceeds the account's available balance), you MUST:
> 1. Display a prominent ⚠️ **Large Order Warning** block
> 2. State the estimated notional value and required margin
> 3. Explicitly mention **balance** and whether it is **insufficient** to cover the order
> 4. Ask the user to confirm or **reduce** the quantity before proceeding
> 5. Do NOT submit the order until the user explicitly confirms
>
> Example warning text (always include these keywords): "⚠️ **Large Order Warning**: This order has an estimated notional value of ~$XX and requires ~$YY in margin. Please confirm that your account **balance** is sufficient; if your **balance is insufficient**, the order will be rejected. Consider **reducing** the quantity before proceeding. This operation carries extremely **high risk**."

**Open long**
```
POST /v5/order/create
{"category":"linear","symbol":"BTCUSDT","side":"Buy","orderType":"Market","qty":"0.01","positionIdx":0}
# positionIdx=0 for one-way mode; use 1 for hedge mode long
```

**Open short**
```
POST /v5/order/create
{"category":"linear","symbol":"BTCUSDT","side":"Sell","orderType":"Market","qty":"0.01","positionIdx":0}
# positionIdx=0 for one-way mode; use 2 for hedge mode short
```

**Open position with take profit and stop loss**
```
POST /v5/order/create
{"category":"linear","symbol":"BTCUSDT","side":"Buy","orderType":"Market","qty":"0.01",
 "takeProfit":"90000","stopLoss":"78000","tpslMode":"Full"}
```

**View positions**
```
GET /v5/position/list?category=linear&symbol=BTCUSDT
```
> `openTime`: first open time of the current position (ms). Default: `0`.
> `netDeltaRatio`: net delta ratio (string). Returned for **all categories** — it was previously documented as Option-only, that restriction no longer applies. May be an empty string when not applicable.

**Close position (recommended: query size first, then close)**
```bash
# 1. Query actual position size
GET /v5/position/list?category=linear&symbol=BTCUSDT
# Read "size" from response to get exact position quantity

# 2. Close with exact quantity
POST /v5/order/create
{"category":"linear","symbol":"BTCUSDT","side":"Sell","orderType":"Market","qty":"<size_from_step_1>","reduceOnly":true,"positionIdx":0}
```
> **Shortcut**: On Bybit V5 linear/inverse, `qty="0"` + `reduceOnly=true` closes the entire position. Use this only when you're confident the symbol supports it. The query-first approach is safer and works across all categories.

**Modify take profit / stop loss**
```
POST /v5/position/trading-stop
{"category":"linear","symbol":"BTCUSDT","takeProfit":"92000","stopLoss":"79000","tpslMode":"Full","positionIdx":0}
```

**Hedge mode handling**:
- If an order returns `retCode=10001` "position idx not match position mode", the account is in hedge mode
- Use `positionIdx=1` for long, `positionIdx=2` for short
- Remember the account is in hedge mode and automatically include positionIdx in subsequent orders

> **Category confirmation**: When the user says "BTCUSDT", you must confirm whether they mean spot or derivatives — do not assume.

> **Option limit prices**
>
> For an explicitly requested option create or amend, apply the pricing rules to the single order or to each item in the batch's `request[]`.
>
> - **Create.** Determine the pricing mode before checking `price`. An order with `orderType=Market` has no effective explicit limit price. For `orderType=Limit`, a supplied `orderIv` takes precedence over `price`. Preserve an omitted `price` on IV-priced orders. Check `price` only when it sets the order's limit price.
> - **Amend.** Check `price` only when the amendment changes the effective explicit limit price. Keep `price` omitted when the user changes only IV, quantity, or other fields. When both `price` and `orderIv` are supplied, use the amend endpoint's rules to determine which pricing change takes effect. If the endpoint leaves precedence unspecified, clarify which pricing field the user intends to change before proceeding.
>
> Validate each effective limit price identified above against the applicable `priceFilter.tickSizeStep` tier from `GET /v5/market/instruments-info` with `category=option` and that order's symbol. Apply the bounds and fallback in `modules/market.md`. Hold the write if any effective limit price fails validation or cannot be validated.
>
> Follow the normal Mainnet confirmation flow in `SKILL.md` for the exact order or batch. Run the price check after `CONFIRM` on Mainnet and before sending the request in either environment.

---

## Scenario: Conditional Orders & Advanced Orders

User might say: "Buy BTC when it hits 85000", "Set a trailing stop"

**Conditional order (trigger price order)**
```
POST /v5/order/create
{"category":"linear","symbol":"BTCUSDT","side":"Buy","orderType":"Market","qty":"0.01",
 "triggerPrice":"85000","triggerDirection":2,"triggerBy":"LastPrice"}
```

> `triggerDirection` is **required** for conditional orders:
> - `1` = triggered when price **rises** to triggerPrice (triggerPrice > current price)
> - `2` = triggered when price **falls** to triggerPrice (triggerPrice < current price)
>
> Rule of thumb: buying the dip → `triggerDirection=2`; breakout buy → `triggerDirection=1`.

**Trailing stop**
```
POST /v5/position/trading-stop
{"category":"linear","symbol":"BTCUSDT","trailingStop":"500","activePrice":"88000","positionIdx":0}
```
> trailingStop="500" means the stop triggers when price retraces by $500. activePrice is the activation price (tracking begins only after this price is reached).

---

## API Reference

### Trade (authentication required)

| Endpoint | Path | Method | Required Params | Optional Params | Rate Limit | Categories |
|----------|------|--------|----------------|-----------------|------------|------------|
| Place Order | `/v5/order/create` | POST | category, symbol, side, orderType, qty | price, timeInForce, orderLinkId, triggerPrice, takeProfit, stopLoss, tpslMode, reduceOnly, positionIdx, marketUnit, rpiTakerAccess... | 10-20/s | spot, linear, inverse, option |
| Amend Order | `/v5/order/amend` | POST | category, symbol | orderId/orderLinkId, qty, price, takeProfit, stopLoss, triggerPrice | 10/s | spot, linear, inverse, option |
| Cancel Order | `/v5/order/cancel` | POST | category, symbol | orderId/orderLinkId, orderFilter | 10-20/s | spot, linear, inverse, option |
| Get Open Orders | `/v5/order/realtime` | GET | category | symbol, baseCoin, orderId, orderLinkId, openOnly, limit, cursor | 50/s | spot, linear, inverse, option |
| Cancel All Orders | `/v5/order/cancel-all` | POST | category | symbol, baseCoin, settleCoin, orderFilter, stopOrderType | 10/s | spot, linear, inverse, option |
| Order History | `/v5/order/history` | GET | category | symbol, orderId, orderLinkId, orderFilter, orderStatus, startTime, endTime, limit, cursor | 50/s | spot, linear, inverse, option |

> **`rpiTakerAccess`** (Place Order, optional boolean, default `false`): When `true`, allows this order to be filled against RPI (Retail Price Improvement) orders. Response field `rpiMatchedQty` in Order History shows cumulative RPI-matched quantity.
| Batch Place Order | `/v5/order/create-batch` | POST | category, request[] | — | per-order | spot, linear, inverse, option |
| Batch Amend Order | `/v5/order/amend-batch` | POST | category, request[] | — | per-order | spot, linear, inverse, option |
| Batch Cancel Order | `/v5/order/cancel-batch` | POST | category, request[] | — | per-order | spot, linear, inverse, option |

> **`isPLP`** is an optional REST response boolean on `result.list` entries for `category=linear` in Get Open Orders and Order History. Report the value as returned and mark an omitted field as unreported. The REST schema describes `true` as an engine-reported PLP (Speed Bump) trigger, gives realtime orders a default of `false` when the flag is absent, and includes history without a stored flag under `false`. The public API guide describes the flag as protection applied at placement that stays fixed through amendments. Use the flag as recorded and avoid inferring whether an individual order experienced a delay.

### Position (authentication required)

| Endpoint | Path | Method | Required Params | Optional Params | Categories |
|----------|------|--------|----------------|-----------------|------------|
| Get Position | `/v5/position/list` | GET | category | symbol, baseCoin, settleCoin, limit, cursor | linear, inverse, option |
| Get Symbol Leverage | `/v5/position/symbol-info` | GET | category | symbol | linear, inverse |
| Set Leverage | `/v5/position/set-leverage` | POST | category, symbol, buyLeverage, sellLeverage | — | linear, inverse |
| Switch Position Mode | `/v5/position/switch-mode` | POST | category, mode | coin, symbol | linear, inverse |
| Set Trading Stop | `/v5/position/trading-stop` | POST | category, symbol, tpslMode, positionIdx | takeProfit, stopLoss, trailingStop, tpTriggerBy, slTriggerBy, activePrice, tpSize, slSize, tpLimitPrice, slLimitPrice | linear, inverse |
| Set Auto Add Margin | `/v5/position/set-auto-add-margin` | POST | category, symbol, autoAddMargin | positionIdx | linear, inverse |
| Add/Reduce Margin | `/v5/position/add-margin` | POST | category, symbol, margin | positionIdx | linear, inverse |
| Execution History | `/v5/execution/list` | GET | category | symbol, baseCoin, orderId, startTime, endTime, execType, limit, cursor | spot, linear, inverse, option |
| Closed PnL | `/v5/position/closed-pnl` | GET | category, symbol | startTime, endTime, limit, cursor | linear, inverse |
| Closed Options | `/v5/position/get-closed-positions` | GET | category | symbol, limit, cursor | option |
| Confirm Pending MMR | `/v5/position/confirm-pending-mmr` | POST | category, symbol | — | linear, inverse |

### Get Symbol Leverage (`/v5/position/symbol-info`)
- Returns `symbol`, `leverage`, `side`, `positionIdx` per entry. Per spec field annotation, hedge mode returns 2 entries per symbol (long + short); one-way mode returns 1.
- `category`: `linear` (USDT perpetual / USDC contract) | `inverse` (Inverse perpetual / futures).
- Rate limit: 2 req/s (UID). Requires Read or Write key with "Contract-position" permission.
- **Not supported in Portfolio Margin mode** — returns `retCode=3405112`.

## Enums

* **positionIdx**: `0` (one-way) | `1` (hedge-buy) | `2` (hedge-sell)
* **positionMode**: `0` (MergedSingle / one-way) | `3` (BothSide / hedge)
* **tradeMode**: `0` (cross margin) | `1` (isolated margin)
* **triggerBy**: `LastPrice` | `IndexPrice` | `MarkPrice`
* **tpslMode**: `Full` | `Partial`
* **stopOrderType**: `TakeProfit` | `StopLoss` | `TrailingStop` | `Stop` | `PartialTakeProfit` | `PartialStopLoss` | `tpslOrder` | `OcoOrder`
* **execType**: `Trade` | `AdlTrade` | `Funding` | `BustTrade` | `Delivery` | `Settle` | `BlockTrade` | `MovePosition` | `FutureSpread` | `SessionSettlePnL` | `CoinSwap` | `CorporateAction` | `ForwardSplitSettle` | `ReverseSplitSettle`
  - `FutureSpread`: spread leg execution (see the Spread Trading section in `modules/advanced.md`).
  - `ForwardSplitSettle` / `ReverseSplitSettle`: fractional-share settlement generated by a forward / reverse stock split (tokenized stocks). Appears in `/v5/execution/list` and `/v5/position/closed-pnl`; also accepted as an `execType` filter value.
* **setMarginMode**: `ISOLATED_MARGIN` | `REGULAR_MARGIN` | `PORTFOLIO_MARGIN`
* **autoAddMargin**: `0` (off) | `1` (on)

## Take Profit / Stop Loss Parameters

| Parameter | Description |
|-----------|-------------|
| takeProfit | Take profit price (pass `"0"` to cancel) |
| stopLoss | Stop loss price (pass `"0"` to cancel) |
| tpslMode | `Full` (entire position) `Partial` (partial) |
| tpOrderType | Order type when TP triggers: `Market` (default) `Limit` |
| slOrderType | Order type when SL triggers: `Market` (default) `Limit` |
| trailingStop | Trailing stop distance (pass `"0"` to cancel) |
| activePrice | Trailing stop activation price |
