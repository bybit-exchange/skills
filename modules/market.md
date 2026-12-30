# Module: Market Data

> This module is loaded on-demand by the Bybit Trading Skill. Public market-data endpoints require no authentication. Institutional connection limits and hourly liquidity performance require signed main-account API requests.

## Scenario: Check Market Data

User might say: "What's the BTC price?", "Show me ETH chart", "What's the current funding rate?"

**Get real-time price**
```
GET /v5/market/tickers?category=spot&symbol=BTCUSDT
GET /v5/market/tickers?category=linear&symbol=BTCUSDT  (derivatives)
```

**Get candlestick/kline data**
```
GET /v5/market/kline?category=linear&symbol=BTCUSDT&interval=60&limit=100
```
interval: `1` `3` `5` `15` `30` `60` `120` `240` `360` `720` `D` `W` `M` (minutes or day/week/month)

**Get funding rate**
```
GET /v5/market/funding/history?category=linear&symbol=BTCUSDT&limit=10
```

**Get orderbook depth**
```
GET /v5/market/orderbook?category=linear&symbol=BTCUSDT&limit=50
```

**Discover option underlyings**
```
GET /v5/market/option-base-coins
GET /v5/market/option-base-coins?underlyingType=2
```
Use the returned base coins instead of a hard-coded list. Check `hasSymbol=1` before querying `/v5/market/instruments-info?category=option&baseCoin=<baseCoin>`.

**Check a TradFi split or dividend**
```
GET /v5/market/corporate-action?baseCoin=AAPL
```
Include `category` only when the user specifies a product category (`option`, `linear`, or `inverse`).
For a question like "When does the AAPL split take effect?", check `retCode` first, then report the matching action's status, effective time in UTC, and split factor or dividend schedule. Use `result.nextPageCursor` to continue when more records are needed.

**Check an option limit price**
```
GET /v5/market/instruments-info?category=option&symbol=<optionSymbol>
```
Use the exact option symbol and check `retCode`. Read the instrument's current `priceFilter` and report whether the requested price fits the applicable band and increment. A price-check request uses only public GETs.

---

## Scenario: Check Institutional Connection Limits

User might say: "Show our institutional WebSocket connection limits", "How many Spot SBE connections are in use?"

Use a signed **main-account API Key** with the **Institutional GET Requests** instructions in `SKILL.md`. Sign an empty query string:
```
GET /v5/ins/connection-limit
```
Select separately configured, locally stored main-account credentials for this query only; keep the session's subaccount trading credentials and OAuth account unchanged. If only subaccount credentials are available, stop this query and guide the user to configure a separate main-account key locally, without requesting its secret in chat. Do not send `uid`, `ins_id`, any other business query parameter, or a request body. Check `retCode` before reading the result. Report each domain's Spot JSON, Spot SBE, Derivatives JSON, and Derivatives SBE counts separately, using the interpretation below. This read-only query needs no prerequisite write operation.

---

## Scenario: Check Hourly Institutional Liquidity Performance

User might say: "Show hourly liquidity performance for target `example-target` at 08:00 Singapore time yesterday."

Use the exact target ID and convert the requested hour to UTC. In this example, 08:00 Singapore time is 00:00 UTC on the same date. Confirm the requested hour or time zone if it is unclear.

```
GET /v5/ins/liquidity/performance?targetId=<targetId>&dateHour=<YYYY-MM-DD>T00:00:00
```

As with connection limits, sign locally for the selected environment using separate credentials. This query requires an institutional main-account API Key with read permission. Use it only for the requested read-only query and keep the session's subaccount trading credentials and OAuth account unchanged. If the required key is unavailable, stop the query and guide the user to configure it locally. Keep secrets out of chat and logs.

Use the **Institutional GET Requests** instructions in `SKILL.md` to sign the exact encoded query string for the selected environment. Send only `targetId` and `dateHour`, with no request body. The authenticated account determines the institution. Check `retCode` before reading `result.list` and report the available rows for the requested UTC hour. This read-only query needs no prerequisite write operation.

---

## API Reference

| Endpoint | Path | Method | Required Params | Optional Params | Categories |
|----------|------|--------|----------------|-----------------|------------|
| Kline | `/v5/market/kline` | GET | symbol, interval | category, start, end, limit | spot, linear, inverse |
| Mark Price Kline | `/v5/market/mark-price-kline` | GET | category, symbol, interval | start, end, limit | linear, inverse |
| Index Price Kline | `/v5/market/index-price-kline` | GET | category, symbol, interval | start, end, limit | linear, inverse |
| Premium Index Kline | `/v5/market/premium-index-price-kline` | GET | category, symbol, interval | start, end, limit | linear |
| Instruments Info | `/v5/market/instruments-info` | GET | category | symbol, baseCoin, limit, cursor, status | spot, linear, inverse, option |
| Option Base Coins | `/v5/market/option-base-coins` | GET | — | underlyingType | option |
| Corporate Action | `/v5/market/corporate-action` | GET | — | category, baseCoin, actionType, limit, cursor | option, linear, inverse |
| Orderbook | `/v5/market/orderbook` | GET | category, symbol | limit | spot, linear, inverse, option |
| Tickers | `/v5/market/tickers` | GET | category | symbol, baseCoin, expDate | spot, linear, inverse, option |
| Funding Rate History | `/v5/market/funding/history` | GET | category, symbol | startTime, endTime, limit | linear, inverse |
| Recent Trades | `/v5/market/recent-trade` | GET | category, symbol | baseCoin, limit | spot, linear, inverse, option |
| Open Interest | `/v5/market/open-interest` | GET | category, symbol, intervalTime | startTime, endTime, limit, cursor | linear, inverse |
| Historical Volatility | `/v5/market/historical-volatility` | GET | category | baseCoin, period, startTime, endTime | option |
| Insurance Fund | `/v5/market/insurance` | GET | — | coin | — |
| Risk Limit | `/v5/market/risk-limit` | GET | category | symbol | linear, inverse |
| Delivery Price | `/v5/market/delivery-price` | GET | category | symbol, baseCoin, limit, cursor | linear, inverse, option |
| Long/Short Ratio | `/v5/market/account-ratio` | GET | category, symbol, period | limit | linear, inverse |
| Price Limit | `/v5/market/price-limit` | GET | symbol | category | linear, inverse |
| Index Components | `/v5/market/index-price-components` | GET | indexName | — | — |
| Fee Group | `/v5/market/fee-group-info` | GET | productType | groupId | — |
| New Delivery Price | `/v5/market/new-delivery-price` | GET | category, baseCoin | settleCoin | linear, inverse, option |
| ADL Alert | `/v5/market/adlAlert` | GET | — | symbol | linear, inverse |
| RPI Orderbook | `/v5/market/rpi_orderbook` | GET | symbol, limit | category | spot |
| Server Time | `/v5/market/time` | GET | — | — | — |
| System Status | `/v5/system/status` | GET | — | id, state | — |
| Announcements | `/v5/announcements/index` | GET | — | locale, type, tag, page, limit | — |
| Institutional Connection Limits | `/v5/ins/connection-limit` | GET | — | — | — |
| Hourly Institutional Liquidity Performance | `/v5/ins/liquidity/performance` | GET | targetId, dateHour | — | — |

## Endpoint Notes

### Institutional Response Metadata

- For both institutional queries, check `retCode` even on HTTP `200`. `0` means success. The V5 envelope includes `retMsg`, `result`, `retExtInfo` (currently `{}`), and `time` (server response time in Unix milliseconds).
- `X-Bapi-Limit` is the request allowance for the endpoint and account. `X-Bapi-Limit-Status` is the remaining allowance in the current window and can be `"0"` on success. `X-Bapi-Limit-Reset-Timestamp` is the reset time as a Unix-millisecond string. `Traceid` can be used to correlate the request with backend logs. Read WebSocket capacity from the connection-limit `result`.

### Institutional Connection Limits (`/v5/ins/connection-limit`)

- Authentication is required: use a signed main-account API Key; subaccounts are rejected with `10005`. The account identity comes from authentication, not a caller-supplied `uid` or `ins_id`.
- On `retCode=0`, `result` is a nonempty **array**, with no `result.list` wrapper. Each item contains `host` (institution/customer name), `endpointDomain` (domain without scheme or path), `spot.json`, `spot.sbe`, `derivative.json`, and `derivative.sbe`. Each protocol has non-negative integer `max` and `current`; products have no aggregate `max/current` or `protocols` wrapper.
- JSON and SBE capacity is independent: do not sum limits/counts or borrow unused capacity across protocols. Each derivatives protocol includes both linear and inverse connections. Counts cover the entire domain, not only the requesting API Key or UID, and count connections rather than subscription topics.
- Source defaults are `1500` per Spot protocol and `3000` per derivatives protocol. Valid domain-specific limits override defaults, including a valid `max=0`; unavailable limit configuration falls back to source defaults. `current` can exceed `max` and is not clipped.
- Missing, stale, invalid, or unavailable monitoring data returns integer `current=0`, never null or omitted. This fallback does **not** prove there are no live connections; `current=0` does not guarantee a new connection will be accepted.
- Domains are cached for 5 minutes. Tokyo (`TYO`) metrics refresh approximately every 60 seconds, with a maximum snapshot age of 120 seconds; backends refresh independently. The envelope's `time` is server response time, not metrics collection time. Tokyo collection failures do not fall back to other regions.
- The domain list currently includes GW, WS, and WS-Primary service types. A returned GW/API gateway domain does not establish WebSocket path support. The query does not open/close connections or modify limits, whitelists, or account state.
- Request limit is **1/s per UID + path, burst=1**.
- HTTP 200 does not imply success. Non-zero business responses have `result={}`: `180001` means no eligible institution domains (not distinguishable from a missing institution), `10005` means main-account/permission failure, and `10016` means dependency lookup/data unavailable. Interpret `180001` in this endpoint's context; Alpha Prediction uses the same number for a different error. Standard V5 errors: `10002` timestamp/window, `10003` API Key, `10004` signature, `10006` request rate limit. HTTP `403` is gateway access denial; HTTP `429` is a gateway system rate limit. Reduce request frequency before retrying rate limits.

### Hourly Institutional Liquidity Performance (`/v5/ins/liquidity/performance`)

- `targetId` is a nonblank, case-sensitive assessment target ID of up to 128 characters. `dateHour` is a UTC hour in `YYYY-MM-DDTHH:00:00` format, without `Z` or a time zone offset. The rolling 30-day window includes the current UTC hour. Validate the calendar date and window before sending.
- Use the V5 signing headers `X-BAPI-API-KEY`, `X-BAPI-SIGN`, `X-BAPI-TIMESTAMP`, and `X-BAPI-RECV-WINDOW`. The request timestamp is in Unix milliseconds. Send an explicit receive window, such as `5000`, and sign using that value.
- `retCode=0` returns a nonempty `result.list` for the target and hour. Records can arrive independently, so the list can represent partial coverage. Nonzero business codes return `result={}`. On this endpoint, `180002` (`Hourly data unconfirmed`) means no records are available for the requested target and hour. Report the data as unavailable.
- Each record includes `targetId`, UTC `date` (`YYYY-MM-DD`), UTC `hour` (`0`–`23`), `symbol`, `bizType`, and `baseCoin`. `tradingSession` (for example, `RTH` or `NRTH`) and `symbolGroup` can be `null`. `totalSnapshots` is an unsigned 32-bit integer and `completedSnapshots` is an unsigned 32-bit integer or `null`.
- `bestBidAskSpreadRequired` and `bestBidAskSpreadAverage` are decimal strings or `null`. `depthMetrics` can be empty. Each band's `bps` is a JSON number and can be fractional, for example `5.5`. `combinedDepthRequired`, `combinedDepthAverage`, `bidDepthRequired`, `bidDepthAverage`, `askDepthRequired`, `askDepthAverage`, and `depthAverage` are decimal strings or `null`.
- Preserve decimal precision and fractional bands when reporting results. Show `null` as unavailable and keep numeric `0` or decimal string `"0"` as reported values. An empty `depthMetrics` array means no bands were returned. Compare each available measurement with its corresponding requirement and flag gaps that prevent assessing the full hour.
- The request limit is **one request per second per UID and path, burst of one**. Space requests and retries accordingly. Reduce request frequency on `10006` (API rate limit) or HTTP `429` (gateway rate limit). HTTP `403` means gateway access denied. Check parameters on `10001`, timestamp and receive window on `10002`, key and environment on `10003`, signature on `10004`, and main-account read permission on `10005`. Treat `10016` as a server error.

### Corporate Action (`/v5/market/corporate-action`)

- This public, read-only endpoint returns TradFi actions retained for 14 days, newest `effectiveTime` first. All query parameters are optional. Filter by `category` (`option`, `linear`, `inverse`), `baseCoin`, or `actionType` (`ForwardSplit`, `ReverseSplit`, `Dividend`). Use integer `limit` for the page size.
- Check `retCode` before reading `result`. A nonzero code can arrive with HTTP `200` and `result: null`, for example `10001` for an invalid category. On success, read `result.list` and pass a nonempty `result.nextPageCursor` as `cursor` with the same filters to fetch the next page. An empty cursor ends pagination. For HTTP `400`, check query values. For HTTP `429`, reduce request frequency before retrying.
- Records identify the action by `symbol`, `baseCoin`, and `actionType`, with `category` when present. `status` is `WAITING`, `PROCESSING`, `SUCCESS`, or `POST_ONLY`. `effectiveTime` is a Unix timestamp in milliseconds. In `PROCESSING`, it is `limitStartTime` for forward and reverse splits and `firstSettlementTimeUtc` for dividends. The envelope's `time` is the server timestamp in milliseconds.
- Interpret `details` according to `actionType`. Splits have `splitFactor` (string) and `splitType` (`FORWARD` or `REVERSE`). Dividends have `dividendAmountPerShare` and `installmentAmountPerShare` (strings), `dividendCurrency`, `installmentCount` (integer), `installmentCoin`, `firstSettlementTimeUtc`, and an `installments` array. Each installment has `installmentNo` (integer), `settlementTimeUtc`, and its own `status` string. Both dividend settlement timestamps are UTC milliseconds.

### Instruments Info (`/v5/market/instruments-info`)

- For `category=linear` or `inverse`, each instrument in `result.list` includes `tags`: `["ST"]` when the symbol has the ST tag, otherwise `[]`. This is a response field, not a request filter; do not assume it is available for spot or option instruments.
- For `category=option`, `priceFilter.tickSizeStep` can list price tiers. Each entry contains `min`, `max`, and `tickSize` as decimal strings. An empty `max` (`""`) leaves that tier open-ended. Apply the instrument's separate `priceFilter.minPrice` and `priceFilter.maxPrice` where provided.
- Validate the proposed price with exact decimal arithmetic and the tick size of the applicable tier. If no tiers are returned, use `priceFilter.tickSize` when the response provides a usable single increment. With example tiers of `0` to `100` at step `1` and `100` to an open end at step `5`, prices `99` and `105` use steps `1` and `5` respectively, subject to the instrument's price limits. The API contract leaves the shared boundary at `100` unspecified.
- If validation fails or the applicable increment is unclear, report the issue and verify the rule or ask for a revised price. Keep the user's requested price unchanged during validation. An explicit request to place or amend an order follows the derivatives module and the normal Mainnet confirmation flow for the exact order the user wants to send.

### Option Base Coins (`/v5/market/option-base-coins`)

- `underlyingType` is the only supported query parameter: integer `0` (crypto), `1` (commodity), `2` (stock), `3` (forex), or `4` (oil). Omit it to discover all available option base coins; do not send `category`.
- `result.list` contains `baseCoin`, `quoteCoin`, `settleCoin`, `optionShowName`, `optionOnlineTime` (milliseconds), `hasSymbol`, and `underlyingType`.
- `hasSymbol`: `0` means no tradable option symbols, `1` means tradable symbols exist. It is `0` when `optionOnlineTime` is `0` or is still in the future.
- Errors: `10001` means invalid parameters (check `underlyingType`); `10006` means rate limited (reduce request frequency and retry after a short delay).

## Enums

* **interval** (kline): `1` | `3` | `5` | `15` | `30` | `60` | `120` | `240` | `360` | `720` | `D` | `W` | `M`
* **intervalTime** (open interest): `5min` | `15min` | `30min` | `1h` | `4h` | `1d`
* **period** (long/short ratio): `5min` | `15min` | `30min` | `1h` | `4h` | `1d`
* **category**: `spot` | `linear` | `inverse` | `option`
