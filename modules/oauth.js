#!/usr/bin/env node
/**
 * Bybit OAuth callback server with PKCE (S256) + atomic token exchange.
 * No client_secret required — uses code_verifier/code_challenge instead.
 * Cross-platform: supports macOS, Linux, and Windows via Node.js.
 *
 * Usage:
 *   node oauth.js --port 9876 --env unify-test-3
 *   node oauth.js --headless --env mainnet
 *   node oauth.js --manual-code <code> --init-file <path> --env mainnet
 *   node oauth.js --exchange <output_file> --env mainnet
 *   node oauth.js --reuse-token --env mainnet
 *   node oauth.js --reuse-token --env mainnet --credential-binding <binding> --sub-member-id 123456
 */

const http = require("http");
const https = require("https");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const os = require("os");
const net = require("net");

const CLIENT_ID = "ai-agent";
const TOKEN_FILE = "oauth_token.json";
const INIT_FILE_SUFFIX = ".init.json";
const TEMP_FILE_TTL_MS = 15 * 60 * 1000;
const CREDENTIAL_BUSY = "OAuth credential update is busy. Retry after the other update finishes";
const LOCK_PREFIX = ".bybit-oauth-lock-";
const MAX_OAUTH_REQUEST_MS = 30000;

const HOSTS = {
  mainnet: {
    authorize: "https://www.bybit.com/oauth",
    api_base: "https://api2.bybit.com",
    token: "https://api2.bybit.com/oauth/v1/public/access_token",
    refresh: "https://api2.bybit.com/oauth/v1/public/refresh_token",
    ai_accounts: "https://api2.bybit.com/oauth/v1/resource/restrict/ai_accounts",
  },
  testnet: {
    authorize: "https://testnet.bybit.com/oauth",
    api_base: "https://api2-testnet.bybit.com",
    token: "https://api2-testnet.bybit.com/oauth/v1/public/access_token",
    refresh: "https://api2-testnet.bybit.com/oauth/v1/public/refresh_token",
    ai_accounts: "https://api2-testnet.bybit.com/oauth/v1/resource/restrict/ai_accounts",
  },
  "unify-test-3": {
    authorize: "https://www.unify-test-3.bybit.com/zh-MY/oauth",
    api_base: "https://api2.unify-test-3.bybit.com",
    token: "https://api2.unify-test-3.bybit.com/oauth/v1/public/access_token",
    refresh: "https://api2.unify-test-3.bybit.com/oauth/v1/public/refresh_token",
    ai_accounts: "https://api2.unify-test-3.bybit.com/oauth/v1/resource/restrict/ai_accounts",
  },
};

function getCredentialDirectory() {
  if (process.env.BYBIT_CRED_DIR) return path.resolve(process.env.BYBIT_CRED_DIR);
  if (process.platform === "win32") {
    const base = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(base, "bybit");
  }
  return path.join(os.homedir(), ".bybit");
}

function statIfPresent(file) {
  try {
    return fs.lstatSync(file);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}

function validateOAuthPath(file) {
  const target = path.resolve(file);
  if (!process.env.BYBIT_CRED_DIR) return target;

  const root = getCredentialDirectory();
  const relative = path.relative(root, target);
  const parts = relative.split(path.sep);
  if (!relative || parts[0] === ".." || path.isAbsolute(relative)) {
    throw new Error("OAuth file must be inside BYBIT_CRED_DIR");
  }
  const rootStat = statIfPresent(root);
  if (rootStat && !rootStat.isDirectory()) {
    throw new Error("BYBIT_CRED_DIR must be a directory, not a symlink");
  }
  if (rootStat && process.geteuid &&
      (rootStat.uid !== process.geteuid() || (rootStat.mode & 0o077) !== 0)) {
    throw new Error("BYBIT_CRED_DIR must be owned by the current user and private (0700)");
  }

  // Check each component below the configured root before accessing the file.
  let current = root;
  for (const [index, part] of parts.entries()) {
    // Windows treats alternate streams and trailing dots/spaces as aliases.
    if (process.platform === "win32" && (/[:]/.test(part) || /[. ]$/.test(part))) {
      throw new Error("Invalid OAuth file path component in BYBIT_CRED_DIR");
    }
    current = path.join(current, part);
    const stat = statIfPresent(current);
    if (!stat) continue;
    if (stat.isSymbolicLink()) throw new Error("OAuth file path must not contain a symlink");
    const isFile = index === parts.length - 1;
    if (isFile ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) {
      throw new Error("OAuth file path must contain directories and a regular file");
    }
  }
  return target;
}

function getCredentialPath() {
  return validateOAuthPath(path.join(getCredentialDirectory(), TOKEN_FILE));
}

function getDefaultOutputPath() {
  return path.join(getCredentialDirectory(), `oauth_callback_${process.pid}_${crypto.randomUUID()}.json`);
}

function validateTemporaryPath(file) {
  const target = validateOAuthPath(file);
  if (path.basename(target).toLowerCase() === TOKEN_FILE) {
    throw new Error("OAuth temporary files must be separate from oauth_token.json");
  }
  if (target.split(path.sep).some((part) => part.toLowerCase().startsWith(LOCK_PREFIX))) {
    throw new Error("OAuth session paths cannot use the credential lock namespace");
  }
  return target;
}

function readOAuthJson(file, temporary = false) {
  const noFollow = temporary || process.env.BYBIT_CRED_DIR ? (fs.constants.O_NOFOLLOW || 0) : 0;
  const flags = fs.constants.O_RDONLY | noFollow | (fs.constants.O_NONBLOCK || 0);
  const fd = fs.openSync(validateOAuthPath(file), flags);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (process.env.BYBIT_CRED_DIR && stat.nlink !== 1)) {
      throw new Error("OAuth input must be a regular file");
    }
    if (temporary && Date.now() - stat.mtimeMs > TEMP_FILE_TTL_MS) {
      throw new Error("OAuth session expired. Start authorization again.");
    }
    return JSON.parse(fs.readFileSync(fd, "utf8"));
  } finally {
    fs.closeSync(fd);
  }
}

function readOAuthJsonIfPresent(file, temporary = false) {
  try {
    return readOAuthJson(file, temporary);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}

function prepareOAuthFile(file) {
  const target = validateOAuthPath(file);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  return validateOAuthPath(target);
}

function writeTemporaryJson(file, data) {
  const target = prepareOAuthFile(file);
  try {
    fs.writeFileSync(target, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    return true;
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    validateOAuthPath(target);
    return false;
  }
}

function saveCallback(file, data) {
  if (writeTemporaryJson(file, data)) return true;
  const existing = readOAuthJson(file, true);
  if (existing?.code !== data.code || existing.state !== data.state ||
      existing.code_verifier !== data.code_verifier ||
      (existing.env !== undefined && existing.env !== data.env)) {
    throw new Error("OAuth callback file belongs to another session");
  }
  return false;
}

function removeTemporaryFile(file) {
  try {
    fs.unlinkSync(validateTemporaryPath(file));
  } catch (err) {
    if (err.code !== "ENOENT") process.stderr.write("Could not remove an OAuth temporary file.\n");
  }
}

function unlinkOAuthFile(file) {
  try {
    fs.unlinkSync(file);
  } catch (err) {
    if (err.code !== "ENOENT") process.stderr.write("Could not remove an OAuth temporary file.\n");
  }
}

function cleanExpiredOAuthFiles() {
  const root = getCredentialDirectory();
  if (!statIfPresent(root)) return;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const isSession = /^oauth_callback_\d+(?:_[a-f0-9-]{36})?(?:_init\.json|\.json(?:\.init\.json)?)$/.test(entry.name);
    const isTokenSave = /^oauth_token\.json\.[a-f0-9-]{36}\.tmp$/.test(entry.name);
    if (!entry.isFile() || !(isSession || isTokenSave)) continue;
    const file = path.join(root, entry.name);
    const stat = statIfPresent(file);
    if (stat?.isFile() && Date.now() - stat.mtimeMs > TEMP_FILE_TTL_MS) removeTemporaryFile(file);
  }
}

function resolveCredentialTarget(file) {
  if (process.env.BYBIT_CRED_DIR || !statIfPresent(file)?.isSymbolicLink()) {
    return file;
  }
  try {
    const target = fs.realpathSync(file);
    if (!fs.lstatSync(target).isFile()) throw new Error("OAuth credential link must point to a regular file");
    return target;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    const link = path.resolve(path.dirname(file), fs.readlinkSync(file));
    const target = path.join(fs.realpathSync(path.dirname(link)), path.basename(link));
    if (statIfPresent(target)) throw new Error("OAuth credential link has an unresolved target");
    return target;
  }
}

function credentialFileRevision(file) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat ? [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(":") : null;
}

async function withCredentialLock(file, operation) {
  const target = prepareOAuthFile(resolveCredentialTarget(file));
  const directory = path.dirname(target);
  fs.accessSync(directory, fs.constants.W_OK);
  const key = crypto.createHash("sha256").update(path.basename(target).normalize("NFC").toLowerCase()).digest("hex").slice(0, 32);
  const prefix = LOCK_PREFIX + key + "-";
  const scope = credentialLockScope();
  const owner = crypto.randomUUID();
  const name = `${prefix}${scope || "unknown"}-${process.pid}-${owner}`;
  const lock = validateOAuthPath(path.join(directory, name));
  const temporary = `${lock}.tmp`;
  const proof = scope && process.platform !== "linux" ? credentialLockProof(owner) : null;
  if (proof) fs.closeSync(fs.openSync(proof, "wx", 0o600));
  try {
    fs.closeSync(fs.openSync(lock, "wx", 0o600));
    try {
      // Publish before scanning. Concurrent contenders may both back off, but cannot both enter.
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === name || !entry.name.startsWith(prefix)) continue;
        const claim = /^(unknown|[0-9a-f]{32})-([1-9]\d{0,9})-([0-9a-f-]{36})$/.exec(entry.name.slice(prefix.length));
        if (!claim) continue;
        const stale = validateOAuthPath(path.join(directory, entry.name));
        const stat = statIfPresent(stale);
        if (!stat) continue;
        const ownerProof = credentialLockProof(claim[3]);
        if (stat.isFile() && scope && claim[1] === scope &&
            (!process.geteuid || stat.uid === process.geteuid()) &&
            (process.platform === "linux" || statIfPresent(ownerProof)?.isFile()) &&
            credentialLockOwnerExited(Number(claim[2]))) {
          // A new owner never reuses an exited process's filename.
          unlinkOAuthFile(validateOAuthPath(stale + ".tmp"));
          unlinkOAuthFile(validateOAuthPath(stale));
          if (process.platform !== "linux") unlinkOAuthFile(ownerProof);
          continue;
        }
        throw new OAuthError("credential_busy", CREDENTIAL_BUSY);
      }
      if (resolveCredentialTarget(file) !== target) throw new OAuthError("credential_changed");
      return await operation({ target, temporary });
    } finally {
      try {
        unlinkOAuthFile(validateOAuthPath(temporary));
      } finally {
        unlinkOAuthFile(validateOAuthPath(lock));
      }
    }
  } finally {
    if (proof) unlinkOAuthFile(proof);
  }
}

function credentialLockScope() {
  let namespace = `${process.platform}:${os.hostname()}`;
  if (process.platform === "linux") {
    try {
      namespace += ":" + fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      namespace += ":" + fs.readlinkSync("/proc/self/ns/pid");
    } catch {
      return null;
    }
  }
  return crypto.createHash("sha256").update(namespace).digest("hex").slice(0, 32);
}

function credentialLockProof(owner) {
  return path.join(os.tmpdir(), `.bybit-oauth-owner-${owner}`);
}

function credentialLockOwnerExited(pid) {
  if (pid > 0x7fffffff) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err.code === "ESRCH";
  }
}

class OAuthError extends Error {
  constructor(code, message = code, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

function saveCredentials(file, data, { target, temporary }, { revision, step } = {}) {
  if (resolveCredentialTarget(file) !== target || credentialFileRevision(target) !== revision) {
    throw new OAuthError("credential_changed", "The credential file changed before saving", { step });
  }
  try {
    if (!writeTemporaryJson(temporary, data)) throw new Error("OAuth credential save file already exists");
    fs.renameSync(temporary, validateOAuthPath(target));
  } catch (err) {
    throw new OAuthError("credential_save_failed", "Could not save OAuth credentials", { step });
  }
}

function credentialBinding(credential) {
  return crypto.createHash("sha256")
    .update(JSON.stringify([credential.env, credential.access_token]))
    .digest("hex");
}

function generateCodeVerifier() {
  return crypto.randomBytes(32).toString("base64url");
}

function generateCodeChallenge(verifier) {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

function findAvailablePort(start, end) {
  return new Promise((resolve, reject) => {
    function tryPort(port) {
      if (port > end) {
        reject(new Error(`No available port in range ${start}-${end}`));
        return;
      }
      const srv = net.createServer();
      srv.once("error", () => tryPort(port + 1));
      srv.once("listening", () => {
        srv.close(() => resolve(port));
      });
      srv.listen(port, "127.0.0.1");
    }
    tryPort(start);
  });
}

function httpPost(urlStr, body) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const postData = typeof body === "string" ? body : new URLSearchParams(body).toString();
    const options = {
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(postData),
        "User-Agent": "bybit-skill-oauth/1.0",
      },
    };
    const req = https.request(options, (res) => {
      let data = "";
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("OAuth response interrupted")));
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error("Invalid JSON response from OAuth server")); }
      });
    });
    const timeout = setTimeout(() => req.destroy(new Error("OAuth request deadline exceeded")), MAX_OAUTH_REQUEST_MS);
    timeout.unref();
    req.once("close", () => clearTimeout(timeout));
    req.on("error", reject);
    req.write(postData);
    req.end();
  });
}

function httpGet(urlStr, headers) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const options = {
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method: "GET",
      headers: { "User-Agent": "bybit-skill-oauth/1.0", ...(headers || {}) },
    };
    const req = https.request(options, (res) => {
      let data = "";
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("OAuth response interrupted")));
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error("Invalid JSON response from OAuth server")); }
      });
    });
    const timeout = setTimeout(() => req.destroy(new Error("OAuth request deadline exceeded")), MAX_OAUTH_REQUEST_MS);
    timeout.unref();
    req.once("close", () => clearTimeout(timeout));
    req.on("error", reject);
    req.end();
  });
}

function maskKey(key) {
  if (!key || key.length < 9) return "***";
  return key.slice(0, 5) + "..." + key.slice(-4);
}

function emitAndExit(initFile, result) {
  if (!writeTemporaryJson(initFile, result)) throw new Error("OAuth initialization file already exists");
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exit(0);
}

function buildQuickResult(status, credPath, args, cred, extra) {
  const result = {
    status,
    credential_path: credPath,
    init_file: getInitFilePath(args.output),
    output_file: args.output,
  };
  if (status === "already_authorized") {
    result.sub_member_id = cred["ai-account"].sub_member_id;
    result.api_key_masked = maskKey(cred["ai-account"].api_key);
  }
  return Object.assign(result, extra);
}

async function quickAuthMode(args) {
  const credPath = getCredentialPath();
  const initFile = getInitFilePath(args.output);

  if (fs.existsSync(credPath)) {
    try {
      const cred = readOAuthJson(credPath);
      const now = Math.floor(Date.now() / 1000);
      const tokenValid = cred.access_token && cred.env === args.env &&
                          (now - cred.created_at) < cred.expires_in;
      const hasAiAccount = cred["ai-account"] && cred["ai-account"].api_key;

      if (tokenValid && hasAiAccount) {
        emitAndExit(initFile, buildQuickResult("already_authorized", credPath, args, cred));
      }

      if (tokenValid) {
        emitAndExit(initFile, buildQuickResult("needs_sub_account", credPath, args, cred));
      }

      if (cred.refresh_token && cred.env === args.env &&
          (now - cred.created_at) < (cred.refresh_token_expires_in || 2592000)) {
        try {
          const refreshed = await refreshCredential(args, credPath, credentialBinding(cred));
          const status = hasAiAccount ? "already_authorized" : "needs_sub_account";
          emitAndExit(initFile, buildQuickResult(status, credPath, args, refreshed, { refreshed: true }));
        } catch (err) {
          if (err instanceof OAuthError && err.code !== "token_refresh_failed" &&
              err.code !== "valid_refresh_token_required") throw err;
        }
      }
    } catch (err) {
      if (err instanceof OAuthError) throw err;
    }
  }

  await main(args);
}

async function refreshCredential(args, credPath, binding = args.credentialBinding) {
  return withCredentialLock(credPath, async (lock) => {
    const revision = credentialFileRevision(lock.target);
    const credential = readOAuthJsonIfPresent(credPath);
    const age = Math.floor(Date.now() / 1000) - credential?.created_at;
    if (!credential?.refresh_token || credential.env !== args.env ||
        !(age < (credential.refresh_token_expires_in || 2592000))) {
      throw new OAuthError("valid_refresh_token_required");
    }
    if (binding && binding !== credentialBinding(credential)) throw new OAuthError("credential_changed");
    let resp;
    try {
      resp = await httpPost(HOSTS[args.env].refresh, { client_id: CLIENT_ID, refresh_token: credential.refresh_token });
    } catch {
      throw new OAuthError("token_refresh_status_unknown", "Could not confirm the refresh result");
    }
    const token = resp?.result || resp;
    const retCode = resp?.retCode ?? resp?.ret_code;
    if (retCode !== undefined && retCode !== 0) {
      throw new OAuthError("token_refresh_failed", "OAuth token refresh failed", { retCode });
    }
    if (typeof token?.access_token !== "string" || !token.access_token) {
      throw new OAuthError("token_refresh_status_unknown", "OAuth response did not include a refreshed access token");
    }
    const updated = {
      ...credential,
      access_token: token.access_token,
      refresh_token: token.refresh_token || credential.refresh_token,
      created_at: Math.floor(Date.now() / 1000),
      expires_in: token.expires_in || credential.expires_in || 86400,
      refresh_token_expires_in: token.refresh_token_expires_in || credential.refresh_token_expires_in || 2592000,
    };
    saveCredentials(credPath, updated, lock, { revision, step: "token_refresh_not_saved" });
    return updated;
  });
}

async function refreshTokenMode(args) {
  const credPath = getCredentialPath();
  const updated = await refreshCredential(args, credPath);
  process.stdout.write(JSON.stringify({ success: true, step: "token_refreshed", credential_binding: credentialBinding(updated) }) + "\n");
}

async function exchangeCredential(args, credPath) {
  return withCredentialLock(credPath, async (lock) => {
    const callbackFile = validateTemporaryPath(args.exchange);
    const callback = readOAuthJsonIfPresent(callbackFile, true);
    if (callback === undefined) throw new OAuthError("callback_file_not_found", `File not found: ${callbackFile}`);
    if (!callback?.code || !callback.code_verifier) {
      throw new OAuthError("invalid_callback", "Missing code or code_verifier in callback file");
    }
    if (callback.env !== undefined && callback.env !== args.env) {
      throw new OAuthError("callback_environment_mismatch");
    }

    const revision = credentialFileRevision(lock.target);
    // Keep the single-use authorization code in memory once a request may be sent.
    fs.unlinkSync(validateTemporaryPath(callbackFile));
    let tokenResp;
    try {
      tokenResp = await httpPost(HOSTS[args.env].token, {
        client_id: CLIENT_ID,
        code: callback.code,
        code_verifier: callback.code_verifier,
      });
    } catch {
      throw new OAuthError("token_exchange_status_unknown", "Could not confirm the OAuth exchange result");
    }
    const tokenData = tokenResp?.result || tokenResp;
    const retCode = tokenResp?.retCode ?? tokenResp?.ret_code;
    if (retCode !== undefined && retCode !== 0) {
      throw new OAuthError("token_exchange_failed", tokenResp?.retMsg || tokenResp?.ret_msg || "OAuth token exchange failed", { retCode });
    }
    if (typeof tokenData?.access_token !== "string" || !tokenData.access_token) {
      throw new OAuthError("token_exchange_status_unknown", "OAuth response did not include an access token");
    }

    const credential = {
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token,
      token_type: tokenData.token_type || "bearer",
      expires_in: tokenData.expires_in || 86400,
      refresh_token_expires_in: tokenData.refresh_token_expires_in || 2592000,
      env: args.env,
      created_at: Math.floor(Date.now() / 1000),
    };

    saveCredentials(credPath, credential, lock, { revision, step: "token_exchange_not_saved" });
    return credential;
  });
}

async function authorizeAIAccount(args) {
  const credPath = getCredentialPath();
  const accountAction = Boolean(args.subMemberId || args.isCreate);
  if (args.exchange) {
    const credential = await exchangeCredential(args, credPath);
    return fetchAIAccount(args, credPath, credential);
  }

  const fetchUsingSavedCredential = async (lock) => {
    const revision = lock && credentialFileRevision(lock.target);
    const existing = readOAuthJsonIfPresent(credPath);
    const now = Math.floor(Date.now() / 1000);
    if (!existing?.access_token || existing.env !== args.env ||
        !(now - existing.created_at < existing.expires_in)) {
      throw new OAuthError("valid_token_required");
    }
    return fetchAIAccount(args, credPath, existing, lock, revision);
  };
  if (accountAction) {
    return withCredentialLock(credPath, fetchUsingSavedCredential);
  }
  return fetchUsingSavedCredential();
}

async function fetchAIAccount(args, credPath, credential, lock, revision) {
  const host = HOSTS[args.env];
  const binding = credentialBinding(credential);
  if (args.credentialBinding && args.credentialBinding !== binding) throw new OAuthError("credential_changed");
  const accountAction = Boolean(lock);
  // Step 2: Get AI sub-account credentials
  let aiAccountUrl = host.ai_accounts;
  const params = [];
  if (args.subMemberId) {
    params.push(`sub_member_id=${encodeURIComponent(args.subMemberId)}`);
  }
  if (args.isCreate) {
    params.push("is_create=true");
  }
  if (params.length) {
    aiAccountUrl += `?${params.join("&")}`;
  }

  let aiResp;
  try {
    aiResp = await httpGet(aiAccountUrl, { Authorization: `Bearer ${credential.access_token}` });
  } catch {
    // The token is already on disk. A write request may have reached the service.
    process.stdout.write(JSON.stringify({
      success: !accountAction,
      step: accountAction ? "ai_account_status_unknown" : "token_saved",
      ai_account_error: accountAction ? "AI sub-account operation outcome is unknown" : "Could not fetch AI sub-accounts",
      credential_path: credPath,
      credential_binding: binding,
      needs_sub_account_selection: false,
    }) + "\n");
    process.exitCode = accountAction ? 1 : 0;
    return;
  }

  const aiRetCode = aiResp?.retCode ?? aiResp?.ret_code;
  const aiRetMsg = aiResp?.retMsg ?? aiResp?.ret_msg;
  if (!aiResp || (aiRetCode !== undefined && aiRetCode !== 0)) {
    const isTerminal = aiRetCode === 20039;
    const unknown = accountAction && !aiResp;
    process.stdout.write(JSON.stringify({
      success: !isTerminal && !accountAction,
      step: isTerminal ? "terminal_error" : unknown ? "ai_account_status_unknown" : "token_saved",
      ai_account_error: aiRetMsg || "Failed to fetch AI accounts",
      ai_account_retCode: aiRetCode,
      credential_path: credPath,
      credential_binding: binding,
      needs_sub_account_selection: false,
    }) + "\n");
    process.exitCode = isTerminal || accountAction ? 1 : 0;
    return;
  }

  const aiResult = aiResp.result || aiResp;

  const accountList = Array.isArray(aiResult) ? aiResult : aiResult?.accounts;

  if (!accountAction && (Array.isArray(accountList) || aiResult?.sub_member_id != null)) {
    const list = Array.isArray(accountList) ? accountList : [aiResult];
    const accounts = list.filter((a) => a?.sub_member_id != null).map((a) => ({
      sub_member_id: a.sub_member_id,
      nickname: a.nickname || "",
    }));
    process.stdout.write(JSON.stringify({
      success: true,
      step: "token_saved",
      needs_sub_account_selection: true,
      accounts: accounts,
      can_create: accounts.length < 5,
      credential_path: credPath,
      credential_binding: binding,
    }) + "\n");
    return;
  }

  const aiAccount = aiResult;
  if (accountAction && typeof aiAccount?.api_key === "string" && aiAccount.api_key &&
      typeof aiAccount.api_secret === "string" && aiAccount.api_secret && aiAccount.sub_member_id != null &&
      (!args.subMemberId || String(aiAccount.sub_member_id) === args.subMemberId)) {
    const updated = {
      ...credential,
      "ai-account": {
        sub_member_id: aiAccount.sub_member_id,
        api_key: aiAccount.api_key,
        api_secret: aiAccount.api_secret,
      },
    };
    saveCredentials(credPath, updated, lock, { revision, step: "ai_account_not_saved" });
    process.stdout.write(JSON.stringify({
      success: true,
      step: "complete",
      credential_path: credPath,
      sub_member_id: aiAccount.sub_member_id,
      api_key_masked: maskKey(aiAccount.api_key),
    }) + "\n");
  } else {
    process.stdout.write(JSON.stringify({
      success: false,
      step: accountAction ? "ai_account_status_unknown" : "token_saved",
      ai_account_error: "Invalid AI sub-account response",
      credential_path: credPath,
      credential_binding: binding,
      needs_sub_account_selection: false,
    }) + "\n");
    process.exitCode = 1;
  }
}

function parseArgs() {
  const args = {
    port: 9876, output: getDefaultOutputPath(), env: "unify-test-3",
    exchange: null, reuseToken: false, refreshToken: false, credentialBinding: null,
    subMemberId: null, isCreate: false, headless: false, manualCode: null, initFile: null, quickAuth: false,
  };
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === "--port" && process.argv[i + 1]) {
      args.port = parseInt(process.argv[++i], 10);
    } else if (process.argv[i] === "--output" && process.argv[i + 1]) {
      args.output = process.argv[++i];
    } else if (process.argv[i] === "--env" && process.argv[i + 1]) {
      args.env = process.argv[++i];
    } else if (process.argv[i] === "--exchange" && process.argv[i + 1]) {
      args.exchange = process.argv[++i];
    } else if (process.argv[i] === "--reuse-token") {
      args.reuseToken = true;
    } else if (process.argv[i] === "--refresh-token") {
      args.refreshToken = true;
    } else if (process.argv[i] === "--credential-binding") {
      args.credentialBinding = process.argv[++i] || "";
    } else if (process.argv[i] === "--sub-member-id" && process.argv[i + 1]) {
      args.subMemberId = process.argv[++i];
    } else if (process.argv[i] === "--is-create") {
      args.isCreate = true;
    } else if (process.argv[i] === "--headless") {
      args.headless = true;
    } else if (process.argv[i] === "--manual-code" && process.argv[i + 1]) {
      args.manualCode = process.argv[++i];
    } else if (process.argv[i] === "--init-file" && process.argv[i + 1]) {
      args.initFile = process.argv[++i];
    } else if (process.argv[i] === "--quick-auth") {
      args.quickAuth = true;
    }
  }
  if (!HOSTS[args.env]) {
    process.stderr.write(`Unknown env: ${args.env}. Available: ${Object.keys(HOSTS).join(", ")}\n`);
    process.exit(1);
  }
  if ([args.exchange, args.reuseToken, args.refreshToken].filter(Boolean).length > 1) {
    throw new Error("--exchange, --reuse-token and --refresh-token are mutually exclusive");
  }
  if (args.subMemberId && args.isCreate) {
    process.stdout.write(JSON.stringify({ success: false, error: "invalid_args", message: "--sub-member-id and --is-create are mutually exclusive" }) + "\n");
    process.exit(1);
  }
  if ((args.subMemberId || args.isCreate) && (!args.reuseToken || !args.credentialBinding)) {
    throw new Error("Sub-account actions require --reuse-token and --credential-binding");
  }
  if (args.credentialBinding !== null &&
      ((!args.reuseToken && !args.refreshToken) || !/^[a-f0-9]{64}$/.test(args.credentialBinding))) {
    throw new Error("Invalid --credential-binding");
  }
  args.output = validateTemporaryPath(args.output);
  validateTemporaryPath(getInitFilePath(args.output));
  if (args.initFile !== null) args.initFile = validateTemporaryPath(args.initFile);
  if (args.exchange !== null) args.exchange = validateTemporaryPath(args.exchange);
  return args;
}

function getInitFilePath(outputPath) {
  return outputPath + INIT_FILE_SUFFIX;
}

const HEADLESS_REDIRECT_URIS = {
  mainnet: "https://www.bybit.com/oauth/callback",
  testnet: "https://testnet.bybit.com/oauth/callback",
  "unify-test-3": "https://www.unify-test-3.bybit.com/oauth/callback",
};

async function headlessMode(args) {
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = generateCodeChallenge(codeVerifier);
  const state = crypto.randomBytes(8).toString("hex");

  const host = HOSTS[args.env];
  const redirectUri = HEADLESS_REDIRECT_URIS[args.env];
  const authorizeUrl =
    `${host.authorize}` +
    `?client_id=${CLIENT_ID}` +
    `&response_type=code` +
    `&scope=ai-account` +
    `&state=${state}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&code_challenge=${codeChallenge}` +
    `&code_challenge_method=S256`;

  const initData = {
    authorize_url: authorizeUrl,
    code_verifier: codeVerifier,
    state: state,
    env: args.env,
    headless: true,
    output_file: args.output,
    credential_path: getCredentialPath(),
  };

  const initFile = getInitFilePath(args.output);
  if (!writeTemporaryJson(initFile, initData)) throw new Error("OAuth initialization file already exists");

  const { code_verifier: _cv, ...publicData } = initData;
  publicData.init_file = initFile;
  process.stdout.write(JSON.stringify(publicData) + "\n");
  process.exit(0);
}

async function manualCodeMode(args) {
  if (!args.manualCode || !args.manualCode.trim()) {
    process.stdout.write(JSON.stringify({ success: false, error: "empty_code", message: "Authorization code cannot be empty" }) + "\n");
    process.exit(1);
  }
  args.manualCode = args.manualCode.trim();

  const initFile = args.initFile;
  const initData = initFile && readOAuthJsonIfPresent(initFile, true);
  if (!initData) {
    // Recover the session from its unconsumed callback after the init file is deleted.
    if (initFile?.endsWith(INIT_FILE_SUFFIX)) {
      const outputFile = validateTemporaryPath(initFile.slice(0, -INIT_FILE_SUFFIX.length));
      const callback = readOAuthJsonIfPresent(outputFile, true);
      if (callback?.code === args.manualCode && callback.env === args.env &&
          callback.state && callback.code_verifier) {
        process.stdout.write(JSON.stringify({ success: true, already_handled: true, output_file: outputFile }) + "\n");
        process.exit(0);
      }
    }
    process.stdout.write(JSON.stringify({ success: false, error: "init_file_not_found", message: `Init file not found: ${initFile}` }) + "\n");
    process.exit(1);
  }

  if (!initData.code_verifier) {
    process.stdout.write(JSON.stringify({ success: false, error: "invalid_init_file", message: "Missing code_verifier in init file" }) + "\n");
    process.exit(1);
  }
  if (initData.env !== undefined && initData.env !== args.env) {
    process.stdout.write(JSON.stringify({ success: false, error: "init_environment_mismatch" }) + "\n");
    process.exit(1);
  }

  const result = {
    code: args.manualCode,
    client_id: CLIENT_ID,
    code_verifier: initData.code_verifier,
    state: initData.state,
    env: args.env,
  };

  const outputFile = validateTemporaryPath(initData.output_file || args.output);
  if (outputFile === initFile) throw new Error("OAuth callback must be separate from its initialization file");
  const saved = saveCallback(outputFile, result);
  removeTemporaryFile(initFile);
  process.stdout.write(JSON.stringify({ success: true, ...(saved ? { step: "code_saved" } : { already_handled: true }), output_file: outputFile }) + "\n");
  process.exit(0);
}

async function main(args) {
  if (!args) args = parseArgs();

  const codeVerifier = generateCodeVerifier();
  const codeChallenge = generateCodeChallenge(codeVerifier);
  const state = crypto.randomBytes(8).toString("hex");
  const host = HOSTS[args.env];

  let port = args.port;
  let serverStarted = false;

  try {
    port = await findAvailablePort(args.port, args.port + 10);
    serverStarted = true;
  } catch (e) {
    process.stderr.write(`Port bind failed (${args.port}-${args.port + 10}): ${e.message}\n`);
  }

  const redirectUri = `http://127.0.0.1:${port}/callback`;

  const authorizeUrl =
    `${host.authorize}` +
    `?client_id=${CLIENT_ID}` +
    `&response_type=code` +
    `&scope=ai-account` +
    `&state=${state}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&code_challenge=${codeChallenge}` +
    `&code_challenge_method=S256`;

  const initData = {
    authorize_url: authorizeUrl,
    code_verifier: codeVerifier,
    state: state,
    env: args.env,
    port: port,
    server_started: serverStarted,
    output_file: args.output,
    credential_path: getCredentialPath(),
  };

  const initFile = getInitFilePath(args.output);
  if (!writeTemporaryJson(initFile, initData)) throw new Error("OAuth initialization file already exists");

  const { code_verifier: _cv, ...publicInitData } = initData;
  publicInitData.init_file = initFile;
  if (!serverStarted) {
    process.stdout.write(JSON.stringify(publicInitData) + "\n");
    process.exit(0);
  }

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, "http://127.0.0.1");

    if (parsed.pathname !== "/callback") {
      res.writeHead(404);
      res.end();
      return;
    }

    const code = parsed.searchParams.get("code");
    const returnedState = parsed.searchParams.get("state");

    if (returnedState !== state) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Authorization failed: state mismatch.");
      return;
    } else if (code) {
      try {
        const result = {
          code: code,
          client_id: CLIENT_ID,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
          state: state,
          env: args.env,
        };
        const saved = fs.existsSync(initFile) && saveCallback(args.output, result);
        removeTemporaryFile(initFile);
        process.stdout.write(JSON.stringify({ status: "ok", output_file: args.output }) + "\n");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(saved ? "Authorization successful! You can close this page." :
          "Authorization already processed. You can close this page.");
      } catch {
        process.stdout.write(JSON.stringify({ error: "callback_save_failed" }) + "\n");
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Could not save the authorization result.");
      }
    } else {
      removeTemporaryFile(initFile);
      process.stdout.write(JSON.stringify({ error: "authorization_failed" }) + "\n");
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Authorization failed.");
    }

    setTimeout(() => {
      server.close();
      process.exit(0);
    }, 500);
  });

  server.listen(port, "127.0.0.1", () => {
    process.stdout.write(JSON.stringify(publicInitData) + "\n");
  });

  const TIMEOUT_MS = 300000;
  setTimeout(() => {
    if (fs.existsSync(args.output) || !fs.existsSync(initFile)) {
      server.close();
      process.exit(0);
    }
    const errResult = { error: "timeout" };
    process.stdout.write(JSON.stringify(errResult) + "\n");
    server.close();
    process.exit(1);
  }, TIMEOUT_MS);
}

async function runCli() {
  const args = parseArgs();
  getCredentialPath();
  cleanExpiredOAuthFiles();
  if (args.exchange || args.reuseToken) {
    await authorizeAIAccount(args);
  } else if (args.refreshToken) {
    await refreshTokenMode(args);
  } else if (args.quickAuth) {
    await quickAuthMode(args);
  } else if (args.headless) {
    await headlessMode(args);
  } else if (args.manualCode) {
    await manualCodeMode(args);
  } else {
    await main(args);
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    if (err instanceof OAuthError) {
      process.stdout.write(JSON.stringify({ success: false, error: err.code, message: err.message, ...err.details }) + "\n");
    } else {
      process.stderr.write(err.message + "\n");
    }
    process.exitCode = 1;
  });
}

module.exports = { getCredentialPath };
