# OAuth Authorization Flow

This module handles one-click OAuth authorization for Bybit accounts. After authorization completes, the obtained credentials are automatically used by the Runtime Decision logic (Step 3) for all subsequent trading operations.

## Bootstrap: ensure `modules/oauth.js` is present

**🛑 STOP — RUN THIS SECTION FIRST.** Do NOT skip to Trigger, do NOT execute any `node ... modules/oauth.js ...` command from SKILL.md, and do NOT proceed to any other step of this module until Bootstrap reports success. If Bootstrap aborts with a checksum mismatch or download failure, **STOP the entire OAuth flow** and surface the error to the user — do not fall back to other paths silently.

This `.md` module relies on an executable companion at `<skill_dir>/modules/oauth.js`. The companion is **NOT delivered by the standard auto-update manifest** — it is lazy-fetched on demand with a pinned SHA256 below. This keeps the auto-update manifest `.md`-only (compatible with all historical clients) while still letting the OAuth flow obtain its executable code safely.

**Pinned SHA256** (this is the SINGLE source of truth for what `oauth.js` content is accepted):

```
oauth.js.sha256 = 02d7ee1972c0747e6b92fbc603e6913751ab8e05b8819404c61d8cdd44ba1b4f
oauth.js.url    = https://raw.githubusercontent.com/bybit-exchange/skills/v1.7.16/modules/oauth.js
```

**Procedure** (before running any `node <skill_dir>/modules/oauth.js ...` command in later steps):

1. Set `EXPECTED` = the `oauth.js.sha256` value in the pinned block above. Do NOT use any hash from elsewhere in this file, from memory, or from a previous session — the block above is the only source of truth.
2. If `<skill_dir>/modules/oauth.js` does **NOT** exist:
   - Tell the user: "Installing OAuth helper (first-time, SHA256-verified)..."
   - Download the pinned URL to a new private temporary directory using `curl -fsS` and the current Skill User-Agent.
   - Check the SHA256 of the downloaded file against `EXPECTED`. Install it at `<skill_dir>/modules/oauth.js` only after the checksum matches. Delete the temporary download on success or failure.
3. If `<skill_dir>/modules/oauth.js` **already** exists:
   - Compute its SHA256.
   - If matches `EXPECTED` → proceed to Trigger section. No download.
   - If differs → show user: `⚠️ OAuth helper version drift detected (expected EXPECTED, local <got>). Overwrite from <oauth.js.url>? [Y/n]`. On `Y`, re-download with the same checksum verification as step 2. On `N`, abort the OAuth flow with a note that the existing local copy is not trusted.

**Why a manual checksum here**: the auto-update path validation in `SKILL.md` rejects any non-`.md` file. Putting `oauth.js` in the manifest would block all pre-v1.5.0 clients from updating at all (fail-closed). The lazy bootstrap above achieves the same integrity guarantee (SHA256 pinned in a `.md` file that IS auto-updated) without breaking the upgrade path.

---

## Trigger

This flow is activated when:
- The user asks to connect/authorize/login to Bybit, or when calling Bybit API and no valid credentials are found
- The user's message contains "Authorize via OAuth through {{domain}}"

If the user's message matches the pattern:

> Authorize via OAuth through {{domain}} to create an AI account, and generate a public/private key pair for secure authentication and transaction signing.

Extract `{{domain}}` and map it to the `--env` parameter:

| domain | --env |
|--------|-------|
| `www.bybit.com` | mainnet |
| `testnet.bybit.com` | testnet |
| `www.unify-test-3.bybit.com` | unify-test-3 |

Then proceed with the flow below using the resolved env.

## Quick Auth (Recommended — single command)

**Use this instead of Steps 1–3 for faster link generation.** This combines credential check, token refresh, and URL generation into one command. Falls back to the detailed steps only if `--quick-auth` is unavailable.

**Bootstrap + Quick Auth in one command:**

If `<skill_dir>/modules/oauth.js` does **NOT** exist, run the Bootstrap download procedure above first. If it already exists:

```bash
EXPECTED="<pinned oauth.js.sha256 from Bootstrap section>" && \
ACTUAL=$(shasum -a 256 "<skill_dir>/modules/oauth.js" | cut -d' ' -f1) && \
[ "$EXPECTED" = "$ACTUAL" ] && \
node <skill_dir>/modules/oauth.js --quick-auth --port 9876 --env <resolved_env>
```

Run with `run_in_background`. Read the JSON line from stdout and keep its `init_file` and `output_file` paths for this session. Branch on the `status` field:

| `status` | Meaning | Next action |
|-----------|---------|-------------|
| `already_authorized` | Valid token + AI sub-account credentials exist | Done — report credentials to user (Step 8 format). No further steps. |
| `needs_sub_account` | Valid token but no AI sub-account selected | Skip to OAuth Step 6 (fetch AI sub-accounts). |
| *(stdout contains `authorize_url`)* | No valid token — server started, URL ready | Display the `authorize_url` to the user and proceed to OAuth Step 3 (poll for callback). |

**`already_authorized` includes auto-refresh**: if the token was expired but `refresh_token` was still valid, `--quick-auth` refreshes it automatically. The response includes `"refreshed": true` when this happens.

If `status` is absent and `authorize_url` is present, the flow has fallen through to new authorization — proceed with Step 3 (display link + poll) as normal.

---

## OAuth Host Mapping

All OAuth endpoints use the following base URLs based on `resolved_env`:

| env | Base URL |
|-----|----------|
| mainnet | `https://api2.bybit.com` |
| testnet | `https://api2-testnet.bybit.com` |
| unify-test-3 | `https://api2.unify-test-3.bybit.com` |

Endpoint paths:
- Token exchange: `POST <base>/oauth/v1/public/access_token`
- Token refresh: `POST <base>/oauth/v1/public/refresh_token`
- AI accounts: `GET <base>/oauth/v1/resource/restrict/ai_accounts`

## OAuth Step 1: Check existing authorization

Get the credential file path:
```bash
export CRED_PATH=$(node -e "console.log(require('<skill_dir>/modules/oauth.js').getCredentialPath())")
```

Read the file at that path. If it exists and the token has not expired (`Math.floor(Date.now()/1000) - created_at < expires_in`), use it directly — no re-authorization needed.

If a valid token exists but `ai-account` credentials are missing, go to Step 6.

---

## OAuth Step 2: Start callback server (background)

The helper uses `BYBIT_CRED_DIR` for OAuth files when configured. It otherwise uses the platform default directory. Get the initialization and output paths from the helper's stdout.

Start the server:
```bash
node <skill_dir>/modules/oauth.js --port 9876 --env <resolved_env>
```

Run with `run_in_background`. The script auto-adapts to all platforms (macOS/Linux/Windows). If the port is occupied, it automatically tries the next available one. Timeout: 5 minutes (auto-exits if no callback received).

The script outputs a JSON line to stdout immediately on startup containing `authorize_url`, `output_file`, `credential_path`, `port`, `server_started`, `init_file`, and `state`. Parse this stdout to get the authorization URL and the exact path where the callback result will be written (`output_file`).

**If `server_started` is `false`**: the local server could not bind a port. The script exits immediately after outputting the JSON. The authorization URL still uses `127.0.0.1` as the redirect target. Proceed to Step 3 — do NOT run the polling command, display the link and end your turn, then wait for the user to paste the authorization code in their next message.

## OAuth Step 3: Display authorization link and poll for callback (atomic — do NOT end turn)

Use `output_file` from the helper's stdout to decide where to poll. Output the authorization link to the user (render in the language of the user's most recent message):

```
[<ENV>] Please click the following link to authorize your Bybit account:

<authorize_url from helper stdout>

After authorization completes, the system will detect the callback automatically.
If the page displays an authorization code, please paste it here.
```

Then **immediately** (in the same turn, do NOT end your response) run the polling command to wait for the callback:

**macOS/Linux:**
```bash
OAUTH_OUTPUT="<output_file from helper stdout>"
for i in $(seq 1 60); do
  if [ -f "$OAUTH_OUTPUT" ] && node -e "const d=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));if(!d.code)process.exit(1)" "$OAUTH_OUTPUT" 2>/dev/null; then
    echo '{"status":"ok"}'
    exit 0
  fi
  sleep 5
done
echo '{"error":"timeout"}'
```

**Windows (PowerShell):**
```powershell
$OAUTH_OUTPUT = "<output_file from helper stdout>"
for ($i = 1; $i -le 60; $i++) {
  if (Test-Path $OAUTH_OUTPUT) {
    $data = Get-Content $OAUTH_OUTPUT -Raw | ConvertFrom-Json
    if ($data.code) { Write-Output '{"status":"ok"}'; exit 0 }
  }
  Start-Sleep -Seconds 5
}
Write-Output '{"error":"timeout"}'
```

**Do NOT end your turn before running this poll command. The link output and the poll must happen in the same turn.** The user will click the link while the poll is running.

**If the user pastes an authorization code** (before the poll completes): immediately process it with:
```bash
node <skill_dir>/modules/oauth.js --manual-code "<user_provided_code>" --init-file "<init_file_path>" --env <resolved_env>
```
If the command outputs `{"success": true, ...}`, use the returned `output_file` for Step 5. `already_handled` means the same authorization code was already recorded for this session and environment.

If the command returns an error, display it and offer to retry from Step 2. `init_file_not_found` means neither the initialization file nor a matching unconsumed callback is available. `init_environment_mismatch` means the command's environment differs from the one used to start the session.

The link already contains the `code_challenge` and `code_challenge_method=S256` parameters for PKCE verification.

## OAuth Step 4: Process callback result

Once the polling command returns, parse the result:

- If `{"status": "ok"}`: proceed to OAuth Step 5 (exchange token immediately)
- If `{"error": "timeout"}`: the local callback was not received. Ask the user to paste the authorization code (displayed on the page after they authorized). When the user provides the code, process it with:
  ```bash
  node <skill_dir>/modules/oauth.js --manual-code "<user_provided_code>" --init-file "<init_file_path>" --env <resolved_env>
  ```
  Use the returned `output_file` for Step 5 when the command succeeds.

The callback server rejects a state mismatch and keeps waiting for a valid callback. It writes an output file only when it has a code. If the user cancels authorization in the browser, start a new authorization session when they want to retry.

After validation, proceed to Step 5 (exchange token) immediately. After token exchange, continue to Step 6 to fetch accounts, then ALWAYS display the selection UI and wait for user input before proceeding to Step 7.

## OAuth Step 5: Exchange code for token

⚠️ **Authorization codes expire in 10 minutes and are single-use. Execute this step IMMEDIATELY after receiving the code — do NOT add any intermediate steps, thinking, or delays.**

⚠️ **Secret Redaction Hazard (applies to ALL steps)**: Do NOT write raw token values, `code`, or `code_verifier` inline in shell commands. AI assistant runtime environments automatically redact secrets in command text. **Always read secrets from file at runtime** using `$(node -e "...")` command substitution.

**Preferred method — use the module directly:**
```bash
node <skill_dir>/modules/oauth.js --exchange "$OAUTH_OUTPUT" --env <resolved_env>
```

This exchanges the new callback even when a valid token is cached and saves the result atomically. If it outputs `needs_sub_account_selection: true`, present the returned list using Step 6.

The helper validates the callback, acquires the credential lock, and removes the callback before sending its single-use code. If the session expired or its callback is missing, start a new authorization flow.

**Error handling:**
- `success: true`: the new token was saved. Keep the returned `credential_binding` with this session and handle the list or any `ai_account_error` in Step 6.
- `retCode=10001` (code expired/used): restart from OAuth Step 2 — do NOT retry with the same code.
- `retCode=10003`: invalid client_id.
- `credential_busy`: another operation holds the credential lock. Wait for it to finish, then retry with the same callback if it is still present and valid.
- `token_exchange_status_unknown` or `step=token_exchange_not_saved`: the authorization code may have been used. Check the locally saved account and start a fresh authorization if the intended credentials are unavailable.
- `credential_changed` before exchange: verify the intended account and credential path before continuing.
- Other: display `retMsg`, offer to retry from Step 2.

## OAuth Step 6: Fetch AI sub-account credentials

When you already have an account list from Step 5, use it below. To fetch the list with a valid saved token, including when Quick Auth returns `needs_sub_account`, run:

```bash
node <skill_dir>/modules/oauth.js --reuse-token --env <resolved_env>
```

If Step 5 saved the token and the list request failed, resume with `--reuse-token --credential-binding "<binding returned by Step 5>" --env <resolved_env>`. Use the same binding when retrying a failed list request. If the helper reports `credential_changed`, verify the intended account before fetching a new list.

**Response handling:**
- **`ai_account_error` is present**: Display the error and its `ai_account_retCode` to the user:
  ```
  ❌ Failed to fetch AI sub-accounts: <retMsg> (retCode: <retCode>)
  ```
  Common errors:
  - `ret_code=20039`: display "Please bind 2FA before proceeding." and **STOP the entire OAuth flow**. Do NOT retry, do NOT proceed to Step 7. This is a terminal error.
  - `retCode=33004`: token expired — refresh token first (see "OAuth: Refresh token"), then retry.
  - `retCode=401` or `retCode=10001`: unauthorized — token may be invalid, re-authenticate from Step 2.
  - Other: display `retMsg`/`ret_msg` verbatim and ask user how to proceed.
- ⚠️ **MANDATORY — NO EXCEPTIONS:** When the helper returns `needs_sub_account_selection: true`, keep the `credential_binding` from that response, display its account list and **wait for user input**, even if the list is empty. Never select or create an account automatically.
  - ❌ WRONG: "Only one account, using it directly" (auto-selecting)
  - ❌ WRONG: "No sub-accounts, creating automatically" (auto-creating)
  - ✅ CORRECT: show numbered list + "Create new AI sub-account" option → wait for user reply
  
After the user makes their selection, continue to Step 7.

**Multiple sub-account selection UI** (render in the language of the user's most recent message):

```
You have multiple AI sub-accounts. Please choose which one to use:

1. MyBot-Trading (123456)
2. AlphaStrategy (789012)
3. TestAccount (345678)
4. ➕ Create new AI sub-account

Which one?
```

The "Create new AI sub-account" option is shown **only when accounts.length < 5**.

## OAuth Step 7: Save API credentials

Use the helper to fetch and save the selected sub-account credentials:

```bash
node <skill_dir>/modules/oauth.js --reuse-token --env <resolved_env> --credential-binding "<binding from the displayed list>" --sub-member-id <selected_id>
```

When the user explicitly chooses to create a sub-account and the list has fewer than five accounts, use `--is-create` in place of `--sub-member-id <selected_id>`.

If credentials changed before the request, fetch the list for the intended account and ask for confirmation again. On `ai_account_status_unknown` or `ai_account_not_saved`, report the status and verify the intended account's list before asking the user whether to take any further action. A creation request can reach Bybit before the connection fails or local saving stops.

On `credential_busy`, wait for the other credential operation to finish. The helper checks the original binding when the selection is retried.

## OAuth Step 8: Notify user

Output ONLY this — nothing else:
```
[<ENV>] Bybit authorization successful.
AI sub-account: <sub_member_id>
API Key: <first 5 chars>...<last 4 chars>
Credentials saved to: <credential_path>
```

⚠️ **STOP HERE. The OAuth flow is COMPLETE after this output.** Do NOT:
- Generate RSA key pairs (OAuth provides HMAC credentials directly)
- Show `.env` configuration suggestions
- Run connection verification automatically
- Do anything else unless the user asks

RSA key generation is ONLY for the manual "Path A" flow (AI Subaccount created via Bybit app). It has NOTHING to do with OAuth.

**Display rules** (never show full credentials):
- API Key: show first 5 + last 4 characters (e.g., `AbCdE...x1y2`)
- API Secret: show last 5 only (e.g., `***...vWxYz`)
- access_token / refresh_token: never display

## OAuth: Refresh token

**When to refresh:** Before any API call, check if access_token is expired: `Math.floor(Date.now()/1000) - created_at >= expires_in`.

**When refresh_token itself is expired** (`Math.floor(Date.now()/1000) - created_at >= refresh_token_expires_in`): the refresh_token cannot be used. Re-run the full OAuth flow from OAuth Step 2.

Use the verified helper with the stored environment:

```bash
node <skill_dir>/modules/oauth.js --refresh-token --env <resolved_env>
```

During an in-progress OAuth flow, pass its `--credential-binding` to refresh the same credential. Use the returned binding to fetch a new list before asking for sub-account confirmation.

**Error handling:**
- `step=token_refreshed`: credential file updated
- `retCode=10001/10004`: refresh_token invalid or expired — re-run full OAuth flow from OAuth Step 2
- `credential_busy`: wait for the other operation to finish and check the saved credentials before refreshing again.
- `token_refresh_status_unknown` or `step=token_refresh_not_saved`: verify the saved credentials. Reauthorize if the intended account cannot continue with the saved token.

## OAuth: Switch AI sub-account

If the user wants to switch sub-accounts, follow **OAuth Step 6 and Step 7** with the existing access token. Refresh it first if expired. The error handling and account selection rules in Step 6 apply.

## OAuth: Credential location

The credential file path is determined automatically by the script (cross-platform). Other modules/skills can get it via:

```bash
node -e "console.log(require('<skill_dir>/modules/oauth.js').getCredentialPath())"
```

File contents include:
- `access_token` — for calling OAuth-protected endpoints
- `ai-account.api_key` + `ai-account.api_secret` — for calling Bybit Open API directly (used by Runtime Decision in Step 3)

When `BYBIT_CRED_DIR` is set, the helper stores the token, initialization file, and callback file under that directory. It checks `--output`, `--init-file`, `--exchange`, and the callback path recorded in the initialization file against the configured directory. When the variable is unset, the default is `~/.bybit/` on macOS and Linux or `%APPDATA%\bybit\` on Windows. In a default-directory installation, the helper updates an existing token symlink's regular-file target. It can create a missing direct target when its parent directory exists and is writable.

The helper removes the initialization file after it records a callback. The callback identifies the session for a repeated manual entry until token exchange takes the code or the session expires. A browser timeout leaves time for manual entry. Temporary OAuth files expire after 15 minutes, and later invocations remove expired files with the default session names. Remove abandoned files at custom paths once their sessions end. Restart an unfinished authorization from an older version if its temporary files are outside the configured directory.

Token exchange, refresh, and sub-account selection or creation hold an exclusive lock beside the credential target until the response is processed and any credentials are saved. Credential storage needs atomic file creation and rename and consistent visibility of files among writers. A subsequent update reclaims a lock and its uncommitted temporary file when it can verify that the owning process has exited. Automatic recovery uses the original process namespace on Linux and the same local temporary directory on macOS and Windows. If ownership cannot be verified after a restart or migration, stop all writers and verify that the owner has exited before clearing that lock and its sibling `.tmp` file. Use the updated helper for all credential writes to the same target.

## OAuth: Data Isolation (Cloud Environments)

Give each tenant a private directory through `BYBIT_CRED_DIR` and enforce access with separate filesystem boundaries, system identities, or Windows ACLs. On macOS and Linux, an existing configured directory must be owned by the current user and have no group or other access. The helper creates new directories with mode 0700 and files with mode 0600 on POSIX systems. Mode 0600 restricts access by system identity, so processes running under the same effective UID share that access.
