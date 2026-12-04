import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { builtCli, checkMapCli, checkMapMain, freePort, removeWhenReleased } from "../../scripts/harness/check-map.mjs";

const json = (status, value) => ({ status, stdout: JSON.stringify(value) });
function cli(over = {}) {
  const answers = {
    serve: json(0, { url: "http://127.0.0.1:4100" }),
    session: json(0, { sessionId: "s1" }),
    map: { status: 0, stdout: "fidelity check: passed\n" },
    shutdown: json(0, {}),
    ...over,
  };
  return vi.fn((args) => answers[args[0]]);
}
const run = (srev, extra = {}) => {
  const log = vi.fn();
  const error = vi.fn();
  return checkMapMain({ root: "/repo", srev, exists: () => true, log, error, ...extra }).then((code) => ({
    code,
    log,
    error,
  }));
};
const commands = (srev) => srev.mock.calls.map(([args]) => args.slice(0, 2).join(" "));

describe("checkMapMain", () => {
  it("checks the committed map in a whole-repository session and stops its hub", async () => {
    const srev = cli();
    const { code, log } = await run(srev);
    expect(code).toBe(0);
    expect(commands(srev)).toEqual(["serve --repo", "session create", "map check", "shutdown"]);
    expect(srev.mock.calls[1][0]).toEqual(["session", "create", "--branch", "HEAD", "--base", "empty"]);
    expect(srev.mock.calls[2][0]).toEqual(["map", "check", "--session", "s1", "--pretty"]);
    expect(log).toHaveBeenCalledWith("Component map: PASS");
  });

  it("fails with the check's report and still stops the hub", async () => {
    const report = "fidelity check: FAILED (1 issue)\n  coverage: api -> store getJob\n";
    const srev = cli({ map: { status: 1, stdout: report } });
    const { code, log, error } = await run(srev);
    expect(code).toBe(1);
    expect(error).toHaveBeenCalledWith(report);
    expect(log).toHaveBeenCalledWith("Component map: FAIL");
    expect(commands(srev).at(-1)).toBe("shutdown");
  });

  it("cannot run without a committed map", async () => {
    const srev = cli();
    const { code, error } = await run(srev, { exists: () => false });
    expect(code).toBe(2);
    expect(srev).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("component-map.json"));
  });

  it("cannot run when the hub does not start, and has nothing to stop", async () => {
    const srev = cli({ serve: { status: 1, stdout: "" } });
    expect((await run(srev)).code).toBe(2);
    expect(commands(srev)).toEqual(["serve --repo"]);
  });

  it("cannot run when the session fails, and stops the hub", async () => {
    const srev = cli({ session: { status: 1, stdout: "" } });
    expect((await run(srev)).code).toBe(2);
    expect(commands(srev)).toEqual(["serve --repo", "session create", "shutdown"]);
  });

  it("cannot run when session create names no session, and stops the hub", async () => {
    for (const stdout of ["not json", "{}"]) {
      const srev = cli({ session: { status: 0, stdout } });
      expect((await run(srev)).code).toBe(2);
      expect(commands(srev)).toEqual(["serve --repo", "session create", "shutdown"]);
    }
  });

  it("cannot run when the map check itself fails, and stops the hub", async () => {
    const srev = cli({ map: { status: 2, stdout: "boom" } });
    const { code, error } = await run(srev);
    expect(code).toBe(2);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("boom"));
    expect(commands(srev).at(-1)).toBe("shutdown");
  });

  it("cannot run, and says why, when the CLI exits 1 without a report", async () => {
    const srev = cli({ map: { status: 1, stdout: "", stderr: '{"error":"hub answered 500"}' } });
    const { code, log, error } = await run(srev);
    expect(code).toBe(2);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("hub answered 500"));
    expect(log).not.toHaveBeenCalledWith("Component map: FAIL");
  });

  it("prints the CLI's error when the hub does not start, and warns when it does not stop", async () => {
    const down = cli({ serve: { status: 1, stdout: "", stderr: "server not built; run: pnpm build" } });
    expect((await run(down)).error).toHaveBeenCalledWith(expect.stringContaining("run: pnpm build"));
    const stuck = cli({ shutdown: { status: 1, stdout: "", stderr: "refused" } });
    const { code, error } = await run(stuck);
    expect(code).toBe(0);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("did not confirm shutdown"));
  });

  it("cleans up the runner after the run", async () => {
    const srev = cli();
    srev.cleanup = vi.fn();
    await run(srev);
    expect(srev.cleanup).toHaveBeenCalledOnce();
  });
});

describe("builtCli", () => {
  it("runs the built CLI on one free port with a temporary data directory", async () => {
    const spawn = vi.fn(() => ({ status: 0, stdout: "ok" }));
    const srev = builtCli("/repo", { spawn, env: { FOO: "bar" }, freePort: async () => 4321 });
    expect(await srev(["serve", "--repo", "/repo"])).toEqual({ status: 0, stdout: "ok", stderr: "" });
    const [file, args, options] = spawn.mock.calls[0];
    expect(file).toBe(process.execPath);
    expect(args).toEqual([join("/repo", "packages/skill/dist/cli.js"), "serve", "--repo", "/repo", "--port", "4321"]);
    expect(options).toMatchObject({ windowsHide: true, timeout: 300_000, encoding: "utf8" });
    expect(options.shell).toBeUndefined();
    expect(options.env.FOO).toBe("bar");
    expect(options.env.SREV_BASE_DIR).toBe(join(options.env.SREV_DATA_DIR, "bases"));
    expect(existsSync(options.env.SREV_DATA_DIR)).toBe(true);
    await srev.cleanup();
    expect(existsSync(options.env.SREV_DATA_DIR)).toBe(false);
  });

  it("does not pass on a developer's provider or hub settings, and returns stderr", async () => {
    const spawn = vi.fn(() => ({ status: 1, stdout: "", stderr: "server not built" }));
    const env = { GRAPH_PROVIDER: "stub", CRG_COMMAND: "crg", SREV_SERVER_URL: "http://localhost:3456", KEEP: "1" };
    const srev = builtCli("/repo", { spawn, env, freePort: async () => 4321 });
    expect(await srev(["serve"])).toEqual({ status: 1, stdout: "", stderr: "server not built" });
    const passed = spawn.mock.calls[0][2].env;
    expect(passed).toMatchObject({ KEEP: "1" });
    expect(Object.keys(passed)).not.toEqual(expect.arrayContaining(["GRAPH_PROVIDER"]));
    expect(passed.CRG_COMMAND).toBeUndefined();
    expect(passed.SREV_SERVER_URL).toBeUndefined();
    await srev.cleanup();
  });

  it("reuses the port and reports a spawn error as a null status", async () => {
    const spawn = vi.fn(() => ({ error: new Error("ENOENT") }));
    const freePort = vi.fn(async () => 4321);
    const srev = builtCli("/repo", { spawn, freePort });
    expect(await srev(["shutdown"])).toEqual({ status: null, stdout: "", stderr: "" });
    await srev(["shutdown"]);
    expect(freePort).toHaveBeenCalledOnce();
    expect(spawn.mock.calls[1][1].at(-1)).toBe("4321");
    await srev.cleanup();
  });
});

describe("removeWhenReleased", () => {
  it("retries while the directory is locked", async () => {
    const remove = vi.fn().mockImplementationOnce(() => {
      throw new Error("EPERM");
    });
    expect(await removeWhenReleased("/tmp/x", { remove, delayMs: 0 })).toBe(true);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenLastCalledWith("/tmp/x", { recursive: true, force: true });
  });

  it("gives up without throwing when the directory stays locked", async () => {
    const remove = vi.fn(() => {
      throw new Error("EPERM");
    });
    expect(await removeWhenReleased("/tmp/x", { remove, attempts: 3, delayMs: 0 })).toBe(false);
    expect(remove).toHaveBeenCalledTimes(3);
  });
});

describe("freePort", () => {
  it("retries when the OS offers the default hub port", async () => {
    const listen = vi.fn().mockResolvedValueOnce(3456).mockResolvedValueOnce(4321);
    expect(await freePort({ listen })).toBe(4321);
    expect(listen).toHaveBeenCalledTimes(2);
  });

  it("returns a real free port that is not the default", async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
    expect(port).not.toBe(3456);
  });
});

describe("checkMapCli", () => {
  it("runs only as the entry script and sets the exit code", async () => {
    const main = vi.fn(async () => 3);
    const file = "/repo/scripts/harness/check-map.mjs";
    const metaUrl = pathToFileURL(file).href;
    expect(await checkMapCli({ metaUrl, argv: ["node"], main })).toBeUndefined();
    expect(await checkMapCli({ metaUrl, argv: ["node", "/elsewhere.mjs"], main })).toBeUndefined();
    const previous = process.exitCode;
    try {
      expect(await checkMapCli({ metaUrl, argv: ["node", file], root: "/tmp/root", main })).toBe(3);
      expect(main).toHaveBeenCalledWith({ root: "/tmp/root" });
    } finally {
      process.exitCode = previous;
    }
  });
});
