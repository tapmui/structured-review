// scripts/harness/check-map.mjs — the committed component map as a verify gate.
// Starts an isolated hub on a free port, creates a whole-repository session and
// runs `srev map check` against the repository's component-map.json.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_PORT = 3456;
const CLI_TIMEOUT_MS = 300_000;

function listenOnFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

/** A free loopback port, never the default hub port. */
export async function freePort({ listen = listenOnFreePort } = {}) {
  let port = await listen();
  while (port === DEFAULT_PORT) port = await listen();
  return port;
}

/**
 * Removes the temporary data directory. The hub exits shortly after answering
 * shutdown, and on Windows its SQLite files stay locked until then, so the
 * removal retries. A directory that stays locked is left behind: it must not
 * change the gate's result. Returns whether the directory was removed.
 */
export async function removeWhenReleased(dir, { remove = rmSync, attempts = 50, delayMs = 200 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      remove(dir, { recursive: true, force: true });
      return true;
    } catch {
      await new Promise((retry) => setTimeout(retry, delayMs));
    }
  }
  return false;
}

/**
 * Default runner: node <root>/packages/skill/dist/cli.js against a hub of its
 * own. The hub's database, log and base checkouts live in one temporary
 * directory, so it neither reads nor sweeps a developer's review state, and it
 * always indexes with the default provider.
 */
export function builtCli(
  root,
  { spawn = spawnSync, env = process.env, freePort: pickPort = freePort, remove = rmSync } = {},
) {
  const dataDir = mkdtempSync(join(tmpdir(), "srev-map-check-"));
  const cli = join(root, "packages", "skill", "dist", "cli.js");
  const hubEnv = { ...env, SREV_DATA_DIR: dataDir, SREV_BASE_DIR: join(dataDir, "bases") };
  for (const inherited of ["GRAPH_PROVIDER", "CRG_COMMAND", "SREV_SERVER_URL"]) delete hubEnv[inherited];
  let portPromise;
  const port = () => (portPromise ??= pickPort());
  const srev = async (args) => {
    const result = spawn(process.execPath, [cli, ...args, "--port", String(await port())], {
      env: hubEnv,
      encoding: "utf8",
      windowsHide: true,
      timeout: CLI_TIMEOUT_MS,
    });
    return { status: result.error ? null : result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  srev.cleanup = () => removeWhenReleased(dataDir, { remove });
  return srev;
}

/** What a command printed; the CLI reports its errors on stderr. */
const outputOf = (result) => [result.stdout, result.stderr].filter(Boolean).join("\n");

function sessionIdOf(stdout) {
  try {
    return JSON.parse(stdout).sessionId;
  } catch {
    return undefined;
  }
}

/**
 * Checks the committed component map against the working tree.
 * Returns 0 when the map passes, 1 when the check reports issues, 2 when the
 * gate cannot run (no map file, hub or session failed). The hub it started is
 * shut down in every outcome after a successful `serve`.
 */
export async function checkMapMain({
  root,
  srev = builtCli(root),
  exists = existsSync,
  log = console.log,
  error = console.error,
}) {
  const mapFile = join(root, "component-map.json");
  try {
    if (!exists(mapFile)) {
      error(`map:check: ${mapFile} is missing; commit the repository's component map`);
      return 2;
    }
    const cannotRun = (what, result) => {
      error(`map:check: ${what}\n${outputOf(result)}`);
      return 2;
    };
    const serve = await srev(["serve", "--repo", root]);
    if (serve.status !== 0) return cannotRun("the hub did not start", serve);
    try {
      const session = await srev(["session", "create", "--branch", "HEAD", "--base", "empty"]);
      if (session.status !== 0) return cannotRun("session create failed", session);
      const sessionId = sessionIdOf(session.stdout);
      if (!sessionId) return cannotRun("session create did not name a session", session);
      const check = await srev(["map", "check", "--session", sessionId, "--pretty"]);
      if (check.status === 0) {
        log("Component map: PASS");
        return 0;
      }
      // The CLI also exits 1 when the check could not be made (hub error,
      // unreadable map); only a printed report is a verdict.
      if (check.status !== 1 || !check.stdout.includes("fidelity check")) {
        return cannotRun("the map check did not run", check);
      }
      error(check.stdout);
      log("Component map: FAIL");
      return 1;
    } finally {
      const stop = await srev(["shutdown"]);
      if (stop.status !== 0) cannotRun("the hub did not confirm shutdown", stop);
    }
  } finally {
    await srev.cleanup?.();
  }
}

/** Runs checkMapMain when the file is the entry point (same shape as securityCli). */
export async function checkMapCli({
  metaUrl = import.meta.url,
  argv = process.argv,
  root = process.cwd(),
  main = checkMapMain,
} = {}) {
  if (!argv[1] || metaUrl !== pathToFileURL(resolve(argv[1])).href) return undefined;
  const code = await main({ root });
  process.exitCode = code;
  return code;
}

await checkMapCli();
