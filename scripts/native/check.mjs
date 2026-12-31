import { mkdtempSync, mkdirSync, readFileSync, rmSync, cpSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import pg from "pg";
import { testMailSink, testIdentity } from "./identity.mjs";
const project = resolve(fileURLToPath(new URL("../..", import.meta.url)));
if (process.platform === "win32")
  throw Error("Use a Linux or macOS shell, or a Linux environment on Windows.");
process.chdir(project);
function cargo(args) {
  const result = spawnSync("cargo", args, {
    encoding: "utf8",
    timeout: 300000,
    cwd: project,
  });
  if (result.status !== 0) throw Error(result.stderr || "Cargo build failed");
  return result.stdout;
}
function executableFor(args, name) {
  const result = cargo([...args, "--locked", "--message-format=json"]);
  const artifacts = result
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter(
      (message) =>
        message.reason === "compiler-artifact" &&
        message.target.name === name &&
        message.executable,
    );
  if (!artifacts.length) throw Error(`Executable not built: ${name}`);
  return artifacts.at(-1).executable;
}
const binary = executableFor(
  ["build", "--package", "convs-service", "--bin", "convs"],
  "convs",
);
const integration = executableFor(
  [
    "test",
    "--package",
    "convs-service",
    "--test",
    "data_integration",
    "--no-run",
  ],
  "data_integration",
);
const previous = process.env.CONVS_PREVIOUS_BINARY
  ? resolve(process.env.CONVS_PREVIOUS_BINARY)
  : undefined;
const pgBin = (program) =>
  process.env.CONVS_PG_BIN_DIR
    ? join(process.env.CONVS_PG_BIN_DIR, program)
    : program;
const root = mkdtempSync(join(tmpdir(), "convs-acceptance-"));
const env = {
  ...process.env,
  ...(process.env.CONVS_PG_LIB_DIR
    ? {
        LD_LIBRARY_PATH: process.env.CONVS_PG_LIB_DIR,
        DYLD_LIBRARY_PATH: process.env.CONVS_PG_LIB_DIR,
      }
    : {}),
  CONVS_MODE: "development",
  CONVS_DB_HOST: "127.0.0.1",
  CONVS_DB_PASSWORD_FILE: `${root}/admin/password`,
  CONVS_RUNTIME_PASSWORD_FILE: `${root}/runtime/password`,
  CONVS_WORKER_PASSWORD_FILE: `${root}/worker/password`,
  CONVS_CURSOR_KEY_FILE: `${root}/cursor/key`,
  CONVS_FACTOR_KEY_FILE: `${root}/factor/key`,
  CONVS_MAIL_KEY_FILE: `${root}/mail/key`,
  CONVS_SMTP_HOST: "127.0.0.1",
  CONVS_MEDIA_DIR: `${root}/media`,
  CONVS_TEST_CONFIRM_DISPOSABLE: "convs-disposable",
};
for (const part of ["admin", "runtime", "worker", "cursor", "factor", "mail", "media"])
  mkdirSync(`${root}/${part}`, { mode: 0o700 });
async function freePort() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
}
const mail = await testMailSink();
env.CONVS_SMTP_PORT = String(mail.port);
let port = await freePort();
env.CONVS_DB_PORT = String(port);
let data = `${root}/data`;
const apiPort = await freePort(),
  workerPort = await freePort();
env.CONVS_HTTP_PORT = String(apiPort);
function execute(cmd, args, overrides = {}, success = true) {
  const x = spawnSync(cmd, args, {
    env: { ...env, ...overrides },
    encoding: "utf8",
    timeout: 65000,
  });
  if (success && x.status !== 0)
    throw Error(`${cmd} ${args[0]} failed: ${x.stderr} ${x.stdout}`);
  if (!success) assert.equal(x.status, 1);
  return x;
}
let services = new Set(),
  running = false;
function dbcmd(action) {
  execute(pgBin("pg_ctl"), [
    "-D",
    data,
    "-l",
    `${root}/pg.log`,
    ...(action === "start"
      ? [
          "-o",
          `-h 127.0.0.1 -p ${port} -c unix_socket_directories= -c log_statement=none -c log_min_error_statement=panic`,
        ]
      : ["-m", "fast"]),
    "-w",
    action,
  ]);
  running = action === "start";
}
async function connect(user = "convs_migrator", database = "convs") {
  const key =
    user === "convs_migrator"
      ? "CONVS_DB_PASSWORD_FILE"
      : user === "convs_worker"
        ? "CONVS_WORKER_PASSWORD_FILE"
        : "CONVS_RUNTIME_PASSWORD_FILE";
  const c = new pg.Client({
    host: "127.0.0.1",
    port,
    user,
    database,
    password: readFileSync(env[key], "utf8"),
  });
  await c.connect();
  return c;
}
async function status(p, path = "ready") {
  try {
    return (
      await fetch(`http://127.0.0.1:${p}/api/v1/health/${path}`, {
        signal: AbortSignal.timeout(4000),
      })
    ).status;
  } catch {
    return 0;
  }
}
async function waitStatus(p, want) {
  for (let i = 0; i < 35; i++) {
    if ((await status(p)) === want) return;
    await sleep(250);
  }
  throw Error(`Missing status ${want}`);
}
async function start(bin, command, p, secret) {
  const proc = spawn(bin, [command], {
    env: { ...env, CONVS_DB_PASSWORD_FILE: secret, CONVS_PORT: String(p) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", () => {});
  proc.stderr.on("data", (d) => process.stderr.write(d));
  services.add(proc);
  await waitStatus(p, 200);
  return proc;
}
async function stop(proc, sig = "SIGTERM") {
  const p = once(proc, "exit");
  proc.kill(sig);
  const [code, signal] = await Promise.race([
    p,
    sleep(15000, undefined, { ref: false }).then(() => {
      throw Error("shutdown timeout");
    }),
  ]);
  services.delete(proc);
  if (sig === "SIGTERM") assert.equal(code, 0);
  else assert.equal(signal, sig);
}
async function waitReceipt(job) {
  for (let i = 0; i < 50; i++) {
    const c = await connect();
    const result = await c.query(
      "SELECT count(*)::int AS n FROM convs.delivery_receipts WHERE job_id=$1",
      [job],
    );
    await c.end();
    if (result.rows[0].n === 1) return;
    await sleep(200);
  }
  throw Error("receipt missing");
}
try {
  if (previous) execute(previous, ["init"]);
  execute(binary, ["init"]);
  const values = [
    "CONVS_DB_PASSWORD_FILE",
    "CONVS_RUNTIME_PASSWORD_FILE",
    "CONVS_WORKER_PASSWORD_FILE",
    "CONVS_CURSOR_KEY_FILE",
  ].map((k) => readFileSync(env[k], "utf8"));
  assert.equal(new Set(values).size, 4);
  execute(binary, ["init"]);
  assert.deepEqual(
    [
      "CONVS_DB_PASSWORD_FILE",
      "CONVS_RUNTIME_PASSWORD_FILE",
      "CONVS_WORKER_PASSWORD_FILE",
      "CONVS_CURSOR_KEY_FILE",
    ].map((k) => readFileSync(env[k], "utf8")),
    values,
  );
  execute(pgBin("initdb"), [
    "-D",
    data,
    "-U",
    "convs_migrator",
    `--pwfile=${env.CONVS_DB_PASSWORD_FILE}`,
    "--auth-host=scram-sha-256",
    "--auth-local=scram-sha-256",
    "--no-locale",
    "--encoding=UTF8",
  ]);
  dbcmd("start");
  let admin = await connect("convs_migrator", "postgres");
  await admin.query("CREATE DATABASE convs");
  await admin.end();
  if (previous) {
    execute(previous, ["migrate"]);
    const old = await start(
      previous,
      "api",
      apiPort,
      env.CONVS_RUNTIME_PASSWORD_FILE,
    );
    await stop(old);
    admin = await connect();
    // An existing synthetic account checks that migration backfills both profile rows.
    const exists = (await admin.query("SELECT to_regclass('convs.accounts') IS NOT NULL AS present")).rows[0].present;
    if (exists) await admin.query("INSERT INTO convs.accounts(id,email,handle,display_name,password_hash,verified_at) VALUES('99999999-9999-4999-8999-999999999999','upgrade@example.test','upgrade_fixture','Upgrade Fixture','not-a-password-hash',now())");
    await admin.end();
  }
  execute(
    binary,
    ["api"],
    {
      CONVS_DB_PASSWORD_FILE: env.CONVS_RUNTIME_PASSWORD_FILE,
      CONVS_PORT: String(apiPort),
    },
    false,
  );
  execute(binary, ["migrate"]);
  execute(binary, ["migrate"]);
  admin = await connect();
  const versions = await admin.query(
    "SELECT version FROM public._sqlx_migrations ORDER BY version",
  );
  assert.deepEqual(
    versions.rows.map((r) => Number(r.version)),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  if (previous) {
    const backfill = await admin.query("SELECT p.account_id,h.handle FROM convs.profiles p JOIN convs.profile_handles h ON h.account_id=p.account_id JOIN convs.accounts a ON a.id=p.account_id WHERE a.handle='upgrade_fixture'");
    const oldAccount = await admin.query("SELECT id FROM convs.accounts WHERE handle='upgrade_fixture'");
    assert.equal(backfill.rowCount,oldAccount.rowCount);
    if(oldAccount.rowCount)assert.equal(backfill.rows[0].handle,"upgrade_fixture");
  }
  await admin.end();
  if (previous) {
    execute(previous, ["api"], {
      CONVS_DB_PASSWORD_FILE: env.CONVS_RUNTIME_PASSWORD_FILE,
      CONVS_PORT: String(apiPort),
    }, false);
    execute(previous, ["migrate"], {}, false);
    console.log("PASS: existing database upgraded, migrations repeat, obsolete API and migrator rejected by compatibility boundary");
  } else {
    console.log(
      "PASS: clean database migrated twice; previous-binary rehearsal skipped",
    );
  }
  const result = execute(integration, [
    "--ignored",
    "--nocapture",
    "--exact",
    "transaction_delivery_roles_and_idempotency",
  ]);
  console.log(result.stdout);
  assert.match(result.stdout, /PASS: atomic rollback/);
  const crash = spawn(
    integration,
    ["--ignored", "--nocapture", "--exact", "commit_and_wait_for_crash"],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  services.add(crash);
  const marker = await Promise.race([
    new Promise((resolve, reject) => {
      let buf = "";
      crash.stdout.on("data", (chunk) => {
        buf += chunk.toString();
        const m = buf.match(/COMMITTED ([\da-f-]{36}) ([\da-f-]{36})/);
        if (m) resolve(m);
      });
      crash.on("exit", (code) =>
        reject(Error(`crash fixture exited early ${code}`)),
      );
      crash.stderr.on("data", (d) => process.stderr.write(d));
    }),
    sleep(20000, undefined, { ref: false }).then(() => {
      throw Error("missing committed marker");
    }),
  ]);
  const [, job, resource] = marker;
  await stop(crash, "SIGKILL");
  admin = await connect();
  assert.equal(
    (await admin.query("SELECT state FROM convs.outbox WHERE id=$1", [job]))
      .rows[0].state,
    "pending",
  );
  assert.equal(
    (
      await admin.query(
        "SELECT revision FROM convs.test_mutations WHERE id=$1",
        [resource],
      )
    ).rowCount,
    1,
  );
  await admin.end();
  console.log(
    "PASS: SIGKILL immediately after durable commit left both the mutation and pending job",
  );
  let api = await start(
    binary,
    "api",
    apiPort,
    env.CONVS_RUNTIME_PASSWORD_FILE,
  );
  let worker = await start(
    binary,
    "worker",
    workerPort,
    env.CONVS_WORKER_PASSWORD_FILE,
  );
  let viewer = await fetch(`http://127.0.0.1:${apiPort}/api/v1/viewer`);
  assert.equal(viewer.status, 200);
  assert.deepEqual(await viewer.json(), { kind: "anonymous" });
  assert.match(viewer.headers.get("cache-control"), /no-store/);
  viewer = await fetch(`http://127.0.0.1:${apiPort}/api/v1/viewer`, {
    headers: { cookie: "__Host-convs_session=" + "ab".repeat(32) },
  });
  assert.equal(viewer.status, 401);
  assert.equal((await viewer.json()).code, "authentication_required");
  await waitReceipt(job);
  await stop(worker);
  worker = await start(
    binary,
    "worker",
    workerPort,
    env.CONVS_WORKER_PASSWORD_FILE,
  );
  await waitReceipt(job);
  admin = await connect();
  assert.equal(
    (
      await admin.query(
        "SELECT count(*)::int n FROM convs.delivery_receipts WHERE job_id=$1",
        [job],
      )
    ).rows[0].n,
    1,
  );
  await admin.end();
  console.log(
    "PASS: real worker restart delivers one internal receipt; unknown session rejected",
  );
  await testIdentity({port:apiPort,mail,connect,provisionStaff:(id,role)=>execute(binary,["staff-grant",id,role]),restart:async(mode)=>{
    await stop(api);
    env.CONVS_REGISTRATION_MODE=mode;
    api=await start(binary,"api",apiPort,env.CONVS_RUNTIME_PASSWORD_FILE);
  }});
  dbcmd("stop");
  await waitStatus(apiPort, 503);
  await waitStatus(workerPort, 503);
  assert.equal(await status(apiPort, "live"), 200);
  dbcmd("start");
  await waitStatus(apiPort, 200);
  await waitStatus(workerPort, 200);
  await stop(worker);
  await stop(api);
  console.log(
    "PASS: database outage readiness, restart recovery, graceful shutdown",
  );
  dbcmd("stop");
  const restored = `${root}/restored`;
  cpSync(data, restored, { recursive: true, preserveTimestamps: true });
  data = restored;
  port = await freePort();
  env.CONVS_DB_PORT = String(port);
  dbcmd("start");
  admin = await connect();
  assert.equal(
    (
      await admin.query(
        "SELECT count(*)::int n FROM convs.delivery_receipts WHERE job_id=$1",
        [job],
      )
    ).rows[0].n,
    1,
  );
  assert.equal(
    (
      await admin.query(
        "SELECT revision FROM convs.test_mutations WHERE id=$1",
        [resource],
      )
    ).rowCount,
    1,
  );
  await admin.end();
  execute(binary, ["migrate"]);
  console.log(
    "PASS: isolated cold-backup copy restored on a different port; receipt and mutation preserved",
  );
  admin = await connect();
  await admin.query(
    "UPDATE public._sqlx_migrations SET checksum=decode('00','hex') WHERE version=2",
  );
  await admin.end();
  execute(binary, ["migrate"], {}, false);
  console.log("PASS: invalid migration checksum rejected on restored copy");
} finally {
  mail.close();
  for (const service of services)
    if (service.exitCode === null) service.kill("SIGKILL");
  if (running) dbcmd("stop");
  try {
    const log = readFileSync(`${root}/pg.log`, "utf8")
      .split("\n")
      .filter((l) => /ERROR|FATAL|PANIC/.test(l));
    if (log.length)
      console.log("Database denial/error lines observed:", log.length);
  } catch {}
  rmSync(root, { recursive: true, force: true });
}
