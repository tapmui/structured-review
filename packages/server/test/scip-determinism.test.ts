// Two independent scip-typescript runs over the same tree must give the same
// reference index, in the same order: the map check, the change marks and the
// review plan are only reproducible if the index is.
import { describe, it, expect, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScipGraphProvider } from "../src/graph/scip.js";
import type { ReferenceIndex } from "../src/graph/references.js";

const repo = mkdtempSync(join(tmpdir(), "srev-determinism-"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

function write(rel: string, text: string) {
  mkdirSync(join(repo, rel, ".."), { recursive: true });
  writeFileSync(join(repo, rel), text);
}
for (const pkg of ["alpha", "beta"]) {
  write(`${pkg}/package.json`, JSON.stringify({ name: pkg, version: "1.0.0", type: "module" }));
  write(
    `${pkg}/tsconfig.json`,
    JSON.stringify({ compilerOptions: { module: "nodenext", target: "es2022", strict: true }, include: ["src"] }),
  );
  write(
    `${pkg}/src/store.ts`,
    "export interface Job { id: number }\nexport function getJob(id: number): Job {\n  return { id };\n}\n",
  );
  write(`${pkg}/src/index.ts`, 'export { getJob } from "./store.js";\n');
  write(
    `${pkg}/src/api.ts`,
    'import * as store from "./index.js";\nimport type { Job } from "./store.js";\n\nexport class Api {\n  read(id: number): Job {\n    return store.getJob(id);\n  }\n}\nexport const api = new Api();\n',
  );
}
const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
git("init", "-q", "-b", "main");
git("config", "user.email", "t@example.com");
git("config", "user.name", "t");
git("add", "-A");
git("commit", "-qm", "base");

const canonical = (index: ReferenceIndex) =>
  JSON.stringify({
    files: index.files,
    definitions: [...index.definitions],
    references: index.references,
    implementations: [...index.implementations],
    barrels: index.barrels,
    gaps: index.gaps,
  });

describe("SCIP indexing", () => {
  it("gives the same reference index, in the same order, on two independent runs", async () => {
    const run = async () => canonical(await new ScipGraphProvider({ repoRoot: repo }).getReferenceIndex());
    const first = await run();
    expect(JSON.parse(first).references.length).toBeGreaterThan(0);
    expect(await run()).toBe(first);
  }, 240_000);
});
