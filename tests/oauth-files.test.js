const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const test = require("node:test");

const oauth = path.resolve(__dirname, "../modules/oauth.js");

function fixture(t, isolated = true) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bybit-oauth-test-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const credentials = path.join(root, "credentials");
  fs.mkdirSync(home, { mode: 0o700 });
  fs.mkdirSync(credentials, { mode: 0o700 });
  const preload = path.join(root, "preload.cjs");
  fs.writeFileSync(preload, `
    const { EventEmitter } = require("node:events");
    require("node:os").homedir = () => process.env.BYBIT_TEST_FAKE_HOME;
    if (process.env.BYBIT_TEST_BEFORE_CREDENTIAL_RENAME) {
      const fs = require("node:fs");
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (String(to).endsWith("oauth_token.json")) {
          fs.writeFileSync(process.env.BYBIT_TEST_BEFORE_CREDENTIAL_RENAME, "ready");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
        }
        return rename(from, to);
      };
    }
    require("node:https").request = (options, respond) => {
      if (process.env.BYBIT_TEST_OAUTH_RESPONSE !== "1") throw new Error("Network disabled in OAuth file tests");
      const token = {
        access_token: "synthetic-token",
        refresh_token: "synthetic-refresh-token",
        expires_in: 3600,
      };
      const account = { sub_member_id: "synthetic-account", api_key: "synthetic-key", api_secret: "synthetic-secret" };
      const isTokenRequest = options.path.endsWith("/access_token") || options.path.endsWith("/refresh_token");
      let payload = token;
      if (!isTokenRequest) {
        payload = options.path.includes("?") || process.env.BYBIT_TEST_SINGLE_ACCOUNT === "1"
          ? account : [{ sub_member_id: account.sub_member_id }];
      }
      const request = new EventEmitter();
      request.setTimeout = () => {};
      request.destroy = (err) => request.emit("error", err);
      request.write = () => {};
      request.end = () => {
        if (process.env.BYBIT_TEST_DURING_TOKEN_REQUEST && isTokenRequest) {
          const fs = require("node:fs");
          fs.writeFileSync(process.env.BYBIT_TEST_DURING_TOKEN_REQUEST, "started");
          setInterval(() => {}, 1000);
          return;
        }
        if (!isTokenRequest && process.env.BYBIT_TEST_LIST_ERROR === "1") {
          request.emit("error", new Error("Synthetic account list connection failure"));
          return;
        }
        if (process.env.BYBIT_TEST_CREDENTIAL_UPDATE) {
          const fs = require("node:fs");
          const file = require("node:path").join(process.env.BYBIT_CRED_DIR, "oauth_token.json");
          fs.writeFileSync(file, process.env.BYBIT_TEST_CREDENTIAL_UPDATE, { mode: 0o600 });
        }
        const response = new EventEmitter();
        respond(response);
        if (!isTokenRequest && process.env.BYBIT_TEST_LIST_ERROR === "aborted") {
          response.emit("aborted");
          return;
        }
        response.emit("data", JSON.stringify({ retCode: 0, result: payload }));
        response.emit("end");
      };
      return request;
    };
  `);
  const env = {
    ...process.env, TMPDIR: root, TEMP: root, TMP: root,
    BYBIT_TEST_FAKE_HOME: home, BYBIT_TEST_PRELOAD: preload,
  };
  // Ignore the caller's runtime preload and credential settings.
  delete env.NODE_OPTIONS;
  delete env.APPDATA;
  delete env.BYBIT_CRED_DIR;
  delete env.BYBIT_TEST_OAUTH_RESPONSE;
  delete env.BYBIT_TEST_LIST_ERROR;
  delete env.BYBIT_TEST_SINGLE_ACCOUNT;
  delete env.BYBIT_TEST_CREDENTIAL_UPDATE;
  delete env.BYBIT_TEST_DURING_TOKEN_REQUEST;
  delete env.BYBIT_TEST_BEFORE_CREDENTIAL_RENAME;
  if (isolated) env.BYBIT_CRED_DIR = credentials;
  return { root, home, credentials, env };
}

function cliArgs(env, ...args) {
  return ["--require", env.BYBIT_TEST_PRELOAD, oauth, "--env", "testnet", ...args];
}

function run(env, ...args) {
  return spawnSync(process.execPath, cliArgs(env, ...args), {
    env, encoding: "utf8", timeout: 5000,
  });
}

function checked(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function checkPrivate(file) {
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
}

async function waitForFile(file) {
  for (let attempt = 0; !fs.existsSync(file) && attempt < 150; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(fs.existsSync(file), "child process reached the expected operation");
}

test("headless and manual callback files stay in BYBIT_CRED_DIR", (t) => {
  const { credentials, env } = fixture(t);
  const auth = checked(run(env, "--headless"));
  assert.equal(path.dirname(auth.init_file), credentials);
  assert.equal(path.dirname(auth.output_file), credentials);
  assert.equal(auth.credential_path, path.join(credentials, "oauth_token.json"));
  assert.equal(auth.code_verifier, undefined);
  checkPrivate(auth.init_file);

  const callback = checked(run(env, "--manual-code", "synthetic-code", "--init-file", auth.init_file));
  assert.equal(callback.output_file, auth.output_file);
  assert.equal(JSON.parse(fs.readFileSync(callback.output_file)).code, "synthetic-code");
  assert.equal(fs.existsSync(auth.init_file), false);
  checkPrivate(callback.output_file);
});

test("loopback callback stays isolated and a later manual entry resumes the same session", async (t) => {
  const { credentials, env } = fixture(t);
  const proc = spawn(process.execPath, cliArgs(env), { env, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => proc.kill());
  const exit = once(proc, "exit");
  const reader = createInterface({ input: proc.stdout });
  const [line] = await once(reader, "line", { signal: AbortSignal.timeout(5000) });
  const init = JSON.parse(line);
  assert.equal(init.server_started, true);
  assert.equal(path.dirname(init.init_file), credentials);
  const rejected = await fetch(
    `http://127.0.0.1:${init.port}/callback?code=synthetic-browser-code&state=wrong-state`,
    { signal: AbortSignal.timeout(5000) },
  );
  assert.equal(rejected.status, 403);
  assert.equal(fs.existsSync(init.output_file), false);
  const response = await fetch(
    `http://127.0.0.1:${init.port}/callback?code=synthetic-browser-code&state=${init.state}`,
    { signal: AbortSignal.timeout(5000) },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await exit, [0, null]);
  assert.equal(path.dirname(init.output_file), credentials);
  assert.equal(fs.existsSync(init.init_file), false);
  checkPrivate(init.output_file);

  const original = fs.readFileSync(init.output_file, "utf8");
  const manual = checked(run(env, "--manual-code", "synthetic-browser-code", "--init-file", init.init_file));
  assert.equal(manual.already_handled, true);
  assert.equal(manual.output_file, init.output_file);
  assert.equal(fs.readFileSync(init.output_file, "utf8"), original);
  assert.notEqual(run(env, "--manual-code", "other-code", "--init-file", init.init_file).status, 0);
  const wrongEnv = run(env, "--manual-code", "synthetic-browser-code", "--init-file", init.init_file, "--env", "mainnet");
  assert.notEqual(wrongEnv.status, 0);
  assert.equal(fs.readFileSync(init.output_file, "utf8"), original);

  env.BYBIT_TEST_OAUTH_RESPONSE = "1";
  assert.equal(checked(run(env, "--exchange", manual.output_file)).needs_sub_account_selection, true);
  assert.equal(fs.existsSync(init.output_file), false);
  assert.notEqual(run(env, "--manual-code", "synthetic-browser-code", "--init-file", init.init_file).status, 0);
});

test("explicit output, init and exchange paths are confined to the configured directory", (t) => {
  const { root, credentials, env } = fixture(t);
  const outside = path.join(root, "outside.json");
  const result = run(env, "--headless", "--output", outside);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /BYBIT_CRED_DIR/);
  assert.notEqual(run(env, "--manual-code", "synthetic-code", "--init-file", outside).status, 0);
  assert.match(run(env, "--exchange", outside).stderr, /BYBIT_CRED_DIR/);

  const nested = path.join(credentials, "session", "callback.json");
  const init = checked(run(env, "--headless", "--output", nested));
  assert.equal(init.output_file, nested);
  const data = JSON.parse(fs.readFileSync(init.init_file));
  data.output_file = outside;
  fs.writeFileSync(init.init_file, JSON.stringify(data));
  assert.match(run(env, "--manual-code", "synthetic-code", "--init-file", init.init_file).stderr, /BYBIT_CRED_DIR/);
  assert.equal(fs.existsSync(outside), false);
});

test("rejects a callback file from a different session without overwriting it", (t) => {
  const { env } = fixture(t);
  const auth = checked(run(env, "--headless"));
  const unrelated = JSON.stringify({ code: "other-synthetic-code", state: "other-state" });
  fs.writeFileSync(auth.output_file, unrelated);
  assert.match(run(env, "--manual-code", "synthetic-code", "--init-file", auth.init_file).stderr, /another session/);
  assert.equal(fs.readFileSync(auth.output_file, "utf8"), unrelated);
  assert.equal(fs.existsSync(auth.init_file), true);
});

test("configured paths reject symlinks and reserve the token file", { skip: process.platform === "win32" }, (t) => {
  const { root, credentials, env } = fixture(t);
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(credentials, "linked"), "dir");
  assert.match(run(env, "--headless", "--output", path.join(credentials, "linked", "callback.json")).stderr, /symlink/);
  const callback = path.join(credentials, "callback.json");
  fs.symlinkSync(path.join(outside, "untouched.json"), callback);
  assert.match(run(env, "--headless", "--output", callback).stderr, /symlink/);
  assert.notEqual(run(env, "--headless", "--output", path.join(credentials, "oauth_token.json")).status, 0);
});

test("platform defaults and explicit output still work without BYBIT_CRED_DIR", (t) => {
  const { root, home, env } = fixture(t, false);
  const expected = process.platform === "win32"
    ? path.join(home, "AppData", "Roaming", "bybit") : path.join(home, ".bybit");
  assert.equal(path.dirname(checked(run(env, "--headless")).init_file), expected);
  const output = path.join(root, "custom", "callback.json");
  assert.equal(checked(run(env, "--headless", "--output", output)).output_file, output);
});

test("manual retry resolves the exact custom callback path after init cleanup", (t) => {
  const { credentials, env } = fixture(t);
  const outputFile = path.join(credentials, "custom", "SESSION.JSON");
  const auth = checked(run(env, "--headless", "--output", outputFile));
  const args = ["--manual-code", "synthetic-code", "--init-file", auth.init_file];
  assert.equal(checked(run(env, ...args)).output_file, outputFile);
  assert.equal(fs.existsSync(auth.init_file), false);
  const retry = checked(run(env, ...args));
  assert.equal(retry.already_handled, true);
  assert.equal(retry.output_file, outputFile);
});

test("quick auth reads and refreshes a legacy token symlink in the default directory", { skip: process.platform === "win32" }, (t) => {
  const { root, home, env } = fixture(t, false);
  const defaultDir = path.join(home, ".bybit");
  fs.mkdirSync(defaultDir, { mode: 0o700 });
  const linked = path.join(defaultDir, "oauth_token.json");
  const backingFile = path.join(root, "legacy-token.json");
  const token = {
    env: "testnet", access_token: "old-synthetic-token", refresh_token: "old-synthetic-refresh",
    created_at: Math.floor(Date.now() / 1000), expires_in: 3600,
    "ai-account": { sub_member_id: "synthetic-account", api_key: "synthetic-key" },
  };
  fs.writeFileSync(backingFile, JSON.stringify(token), { mode: 0o600 });
  fs.symlinkSync(backingFile, linked, "file");
  assert.equal(checked(run(env, "--quick-auth", "--port", "65535")).status, "already_authorized");

  token.created_at -= 7200;
  fs.writeFileSync(backingFile, JSON.stringify(token));
  env.BYBIT_TEST_OAUTH_RESPONSE = "1";
  const result = checked(run(env, "--quick-auth", "--port", "65535"));
  assert.equal(result.status, "already_authorized");
  assert.equal(result.refreshed, true);
  assert.ok(fs.lstatSync(linked).isSymbolicLink());
  assert.equal(JSON.parse(fs.readFileSync(backingFile, "utf8")).access_token, "synthetic-token");
});

test("exchange saves the token inside BYBIT_CRED_DIR and removes the consumed callback", (t) => {
  const { credentials, env } = fixture(t);
  env.BYBIT_TEST_OAUTH_RESPONSE = "1";
  const auth = checked(run(env, "--headless"));
  checked(run(env, "--manual-code", "synthetic-code", "--init-file", auth.init_file));
  const result = checked(run(env, "--exchange", auth.output_file));
  assert.equal(result.needs_sub_account_selection, true);
  assert.equal(result.credential_path, path.join(credentials, "oauth_token.json"));
  assert.equal(JSON.parse(fs.readFileSync(result.credential_path)).access_token, "synthetic-token");
  assert.equal(fs.existsSync(auth.output_file), false);
  assert.equal(fs.existsSync(auth.init_file), false);
  checkPrivate(result.credential_path);
  env.BYBIT_TEST_OAUTH_RESPONSE = "0";
  const quick = checked(run(env, "--quick-auth"));
  assert.equal(quick.status, "needs_sub_account");
  assert.equal(path.dirname(quick.output_file), credentials);
  assert.equal(path.dirname(quick.init_file), credentials);

  env.BYBIT_TEST_OAUTH_RESPONSE = "1";
  const list = checked(run(env, "--reuse-token"));
  assert.equal(list.needs_sub_account_selection, true);
  assert.equal(checked(run(env, "--reuse-token", "--credential-binding", list.credential_binding,
    "--sub-member-id", "synthetic-account")).step, "complete");
  env.BYBIT_TEST_OAUTH_RESPONSE = "0";
  assert.equal(checked(run(env, "--quick-auth")).status, "already_authorized");
});

test("a new OAuth callback replaces a valid cached token for the same environment", (t) => {
  const { credentials, env } = fixture(t);
  const tokenFile = path.join(credentials, "oauth_token.json");
  fs.writeFileSync(tokenFile, JSON.stringify({
    env: "testnet", access_token: "old-synthetic-token",
    created_at: Math.floor(Date.now() / 1000), expires_in: 3600,
  }), { mode: 0o600 });

  const auth = checked(run(env, "--headless"));
  checked(run(env, "--manual-code", "synthetic-new-code", "--init-file", auth.init_file));
  env.BYBIT_TEST_OAUTH_RESPONSE = "1";
  const result = checked(run(env, "--exchange", auth.output_file));
  assert.equal(result.needs_sub_account_selection, true);
  assert.equal(JSON.parse(fs.readFileSync(tokenFile, "utf8")).access_token, "synthetic-token");
  assert.equal(fs.existsSync(auth.output_file), false);
  assert.notEqual(run(env, "--exchange", auth.output_file).status, 0);
  assert.equal(checked(run(env, "--reuse-token", "--credential-binding", result.credential_binding,
    "--sub-member-id", "synthetic-account")).step, "complete");
});

test("sub-account confirmation is bound to the credentials used for its list", (t) => {
  const { credentials, env } = fixture(t);
  const tokenFile = path.join(credentials, "oauth_token.json");
  const token = {
    env: "testnet", access_token: "first-synthetic-token",
    created_at: Math.floor(Date.now() / 1000), expires_in: 3600,
  };
  fs.writeFileSync(tokenFile, JSON.stringify(token), { mode: 0o600 });
  env.BYBIT_TEST_OAUTH_RESPONSE = "1";
  const list = checked(run(env, "--reuse-token"));
  assert.match(list.credential_binding, /^[a-f0-9]{64}$/);
  fs.writeFileSync(tokenFile, JSON.stringify({ ...token, access_token: "second-synthetic-token" }));
  for (const action of [["--is-create"], ["--sub-member-id", "synthetic-account"]]) {
    const refused = run(env, "--reuse-token", "--credential-binding", list.credential_binding, ...action);
    assert.equal(refused.status, 1);
    assert.equal(JSON.parse(refused.stdout).error, "credential_changed");
  }
  assert.equal(JSON.parse(fs.readFileSync(tokenFile, "utf8"))["ai-account"], undefined);
  const refreshedList = checked(run(env, "--reuse-token"));
  assert.equal(run(env, "--reuse-token", "--is-create").status, 1);
  const saved = checked(run(env, "--reuse-token", "--credential-binding",
    refreshedList.credential_binding, "--sub-member-id", "synthetic-account"));
  assert.equal(saved.step, "complete");
});

test("account-list transport failure reports a saved token and can resume", (t) => {
  const { env, credentials } = fixture(t);
  const auth = checked(run(env, "--headless"));
  checked(run(env, "--manual-code", "synthetic-code", "--init-file", auth.init_file));
  env.BYBIT_TEST_OAUTH_RESPONSE = "1";
  const partial = checked(run({ ...env, BYBIT_TEST_LIST_ERROR: "1" }, "--exchange", auth.output_file));
  assert.equal(partial.step, "token_saved");
  assert.ok(partial.ai_account_error);
  assert.equal(fs.existsSync(auth.output_file), false);
  assert.ok(fs.existsSync(path.join(credentials, "oauth_token.json")));
  const resumed = checked(run(env, "--reuse-token", "--credential-binding", partial.credential_binding));
  assert.equal(resumed.needs_sub_account_selection, true);
  const uncertain = run({ ...env, BYBIT_TEST_LIST_ERROR: "aborted" }, "--reuse-token",
    "--credential-binding", resumed.credential_binding, "--is-create");
  assert.equal(uncertain.status, 1);
  assert.equal(JSON.parse(uncertain.stdout).step, "ai_account_status_unknown");
});

test("a completed sub-account request cannot overwrite credentials updated while it was pending", (t) => {
  const { credentials, env } = fixture(t);
  const tokenFile = path.join(credentials, "oauth_token.json");
  const token = {
    env: "testnet", access_token: "first-synthetic-token",
    created_at: Math.floor(Date.now() / 1000), expires_in: 3600,
  };
  fs.writeFileSync(tokenFile, JSON.stringify(token), { mode: 0o600 });
  env.BYBIT_TEST_OAUTH_RESPONSE = "1";
  const list = checked(run(env, "--reuse-token"));
  const newer = { ...token, access_token: "newer-synthetic-token" };
  const result = run({ ...env, BYBIT_TEST_CREDENTIAL_UPDATE: JSON.stringify(newer) },
    "--reuse-token", "--credential-binding", list.credential_binding, "--sub-member-id", "synthetic-account");
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).step, "ai_account_not_saved");
  assert.deepEqual(JSON.parse(fs.readFileSync(tokenFile, "utf8")), newer);
  assert.ok(!fs.readdirSync(credentials).some((name) => name.startsWith(".bybit-oauth-lock-")));
});

test("listing a single account does not persist its credentials before confirmation", (t) => {
  const { env } = fixture(t);
  const auth = checked(run(env, "--headless"));
  checked(run(env, "--manual-code", "synthetic-code", "--init-file", auth.init_file));
  const list = checked(run({ ...env, BYBIT_TEST_OAUTH_RESPONSE: "1", BYBIT_TEST_SINGLE_ACCOUNT: "1" },
    "--exchange", auth.output_file));
  assert.equal(list.needs_sub_account_selection, true);
  assert.deepEqual(list.accounts, [{ sub_member_id: "synthetic-account", nickname: "" }]);
  assert.equal(JSON.parse(fs.readFileSync(auth.credential_path, "utf8"))["ai-account"], undefined);
});

test("refresh rotates the credential binding and preserves the selected sub-account", (t) => {
  const { credentials, env } = fixture(t);
  const tokenFile = path.join(credentials, "oauth_token.json");
  const account = { sub_member_id: "synthetic-account", api_key: "synthetic-key", api_secret: "synthetic-secret" };
  const token = {
    env: "testnet", access_token: "first-synthetic-token", refresh_token: "first-synthetic-refresh",
    created_at: Math.floor(Date.now() / 1000), expires_in: 3600, "ai-account": account,
  };
  fs.writeFileSync(tokenFile, JSON.stringify(token), { mode: 0o600 });
  env.BYBIT_TEST_OAUTH_RESPONSE = "1";
  const list = checked(run(env, "--reuse-token"));
  const refreshed = checked(run(env, "--refresh-token", "--credential-binding", list.credential_binding));
  assert.equal(refreshed.step, "token_refreshed");
  assert.notEqual(refreshed.credential_binding, list.credential_binding);
  assert.deepEqual(JSON.parse(fs.readFileSync(tokenFile, "utf8"))["ai-account"], account);
  assert.equal(run(env, "--reuse-token", "--credential-binding", list.credential_binding).status, 1);
});

test("a default-directory token link with a missing target can receive credentials", { skip: process.platform === "win32" }, (t) => {
  const { home, env } = fixture(t, false);
  const auth = checked(run(env, "--headless"));
  const target = path.join(home, ".bybit", "managed-token.json");
  fs.symlinkSync(path.basename(target), auth.credential_path, "file");
  checked(run(env, "--manual-code", "synthetic-code", "--init-file", auth.init_file));
  env.BYBIT_TEST_OAUTH_RESPONSE = "1";
  assert.equal(checked(run(env, "--exchange", auth.output_file)).needs_sub_account_selection, true);
  assert.equal(fs.readlinkSync(auth.credential_path), path.basename(target));
  checkPrivate(target);
  assert.equal(fs.existsSync(auth.output_file), false);
});

test("an unresolved legacy token link fails before exchanging the callback", { skip: process.platform === "win32" }, (t) => {
  const { home, env } = fixture(t, false);
  const auth = checked(run(env, "--headless"));
  fs.symlinkSync(path.join(home, "missing-parent", "managed-token.json"), auth.credential_path, "file");
  checked(run(env, "--manual-code", "synthetic-code", "--init-file", auth.init_file));
  const result = run(env, "--exchange", auth.output_file);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ENOENT/);
  assert.ok(fs.existsSync(auth.output_file));
});

test("an old empty lock from the prior draft does not block token exchange", (t) => {
  const { env } = fixture(t);
  const auth = checked(run(env, "--headless"));
  checked(run(env, "--manual-code", "synthetic-code", "--init-file", auth.init_file));
  const lock = auth.credential_path + ".lock";
  fs.writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
  const resumed = checked(run({ ...env, BYBIT_TEST_OAUTH_RESPONSE: "1" }, "--exchange", auth.output_file));
  assert.equal(resumed.needs_sub_account_selection, true);
});

test("a running token exchange blocks a competing exchange and recovers after process exit", async (t) => {
  const { env, root, credentials } = fixture(t);
  const one = checked(run(env, "--headless"));
  const two = checked(run(env, "--headless"));
  checked(run(env, "--manual-code", "synthetic-code-1", "--init-file", one.init_file));
  checked(run(env, "--manual-code", "synthetic-code-2", "--init-file", two.init_file));
  const cached = {
    env: "testnet", access_token: "synthetic-old-token", refresh_token: "synthetic-old-refresh",
    created_at: Math.floor(Date.now() / 1000), expires_in: 3600,
  };
  fs.writeFileSync(one.credential_path, JSON.stringify(cached), { mode: 0o600 });
  const signal = path.join(root, "token-request-started");
  const pending = spawn(process.execPath, cliArgs(env, "--exchange", one.output_file), {
    env: { ...env, BYBIT_TEST_OAUTH_RESPONSE: "1", BYBIT_TEST_DURING_TOKEN_REQUEST: signal },
    stdio: "ignore",
  });
  const exited = once(pending, "exit");
  try {
    await waitForFile(signal);
    assert.equal(fs.existsSync(one.output_file), false);
    const competing = run({ ...env, BYBIT_TEST_OAUTH_RESPONSE: "1" }, "--exchange", two.output_file);
    assert.equal(competing.status, 1);
    assert.equal(JSON.parse(competing.stdout).error, "credential_busy");
    assert.ok(fs.existsSync(two.output_file));
    const refresh = run({ ...env, BYBIT_TEST_OAUTH_RESPONSE: "1" }, "--refresh-token");
    assert.equal(refresh.status, 1);
    assert.equal(JSON.parse(refresh.stdout).error, "credential_busy");
    assert.deepEqual(JSON.parse(fs.readFileSync(one.credential_path, "utf8")), cached);
  } finally {
    pending.kill("SIGKILL");
    await exited;
  }
  const resumed = checked(run({ ...env, BYBIT_TEST_OAUTH_RESPONSE: "1" }, "--exchange", two.output_file));
  assert.equal(resumed.needs_sub_account_selection, true);
  assert.equal(fs.existsSync(two.output_file), false);
  assert.ok(fs.readdirSync(credentials).every((name) => !name.startsWith(".bybit-oauth-lock-")));
});

test("an interrupted atomic save removes the exited owner's temporary credential on recovery", async (t) => {
  const { env, root, credentials } = fixture(t);
  const auth = checked(run(env, "--headless"));
  checked(run(env, "--manual-code", "synthetic-code", "--init-file", auth.init_file));
  const signal = path.join(root, "credential-ready");
  const pending = spawn(process.execPath, cliArgs(env, "--exchange", auth.output_file), {
    env: { ...env, BYBIT_TEST_OAUTH_RESPONSE: "1", BYBIT_TEST_BEFORE_CREDENTIAL_RENAME: signal },
    stdio: "ignore",
  });
  const exited = once(pending, "exit");
  let staged;
  try {
    await waitForFile(signal);
    staged = fs.readdirSync(credentials).find((name) => name.startsWith(".bybit-oauth-lock-") && name.endsWith(".tmp"));
    assert.ok(staged);
    checkPrivate(path.join(credentials, staged));
    assert.equal(fs.existsSync(auth.credential_path), false);
  } finally {
    pending.kill("SIGKILL");
    await exited;
  }
  const next = checked(run(env, "--headless"));
  checked(run(env, "--manual-code", "synthetic-new-code", "--init-file", next.init_file));
  const resumed = checked(run({ ...env, BYBIT_TEST_OAUTH_RESPONSE: "1" }, "--exchange", next.output_file));
  assert.equal(resumed.needs_sub_account_selection, true);
  assert.ok(fs.readdirSync(credentials).every((name) => !name.startsWith(".bybit-oauth-lock-")));
});

test("a local credential change after exchange reports an already-consumed callback", (t) => {
  const { env } = fixture(t);
  const auth = checked(run(env, "--headless"));
  checked(run(env, "--manual-code", "synthetic-code", "--init-file", auth.init_file));
  const newer = { env: "testnet", access_token: "locally-replaced-token" };
  const result = run({ ...env, BYBIT_TEST_OAUTH_RESPONSE: "1", BYBIT_TEST_CREDENTIAL_UPDATE: JSON.stringify(newer) },
    "--exchange", auth.output_file);
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).step, "token_exchange_not_saved");
  assert.deepEqual(JSON.parse(fs.readFileSync(auth.credential_path, "utf8")), newer);
  assert.equal(fs.existsSync(auth.output_file), false);
});

test("expired default session files are removed on the next invocation", (t) => {
  const { credentials, env } = fixture(t);
  const auth = checked(run(env, "--headless"));
  const old = path.join(credentials, "oauth_callback_123_init.json");
  const unrelated = path.join(credentials, "saved-notes.json");
  fs.writeFileSync(old, "{}");
  fs.writeFileSync(unrelated, "{}");
  const expired = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(auth.init_file, expired, expired);
  fs.utimesSync(old, expired, expired);
  fs.utimesSync(unrelated, expired, expired);
  checked(run(env, "--headless"));
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(auth.init_file), false);
  assert.equal(fs.existsSync(unrelated), true);
});

test("rejects a shared credential directory without changing its permissions", { skip: !process.geteuid }, (t) => {
  const { credentials, env } = fixture(t);
  fs.chmodSync(credentials, 0o755);
  assert.match(run(env, "--headless").stderr, /private/);
  assert.equal(fs.statSync(credentials).mode & 0o777, 0o755);
});
