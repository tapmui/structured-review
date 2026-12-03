# Lessons from GitHub Next Projections — Implementation Plan

> **For the orchestrating agent:** use `superpowers-delegated:subagent-driven-development-delegated`
> (or `executing-plans-delegated`) to drive this plan. Each delegate task is one
> `implementer` dispatch; review happens between tasks. Steps use checkbox syntax.
>
> **For the delegate:** read `AGENTS.md` and `docs/harness.md` first. Make the failing
> tests of your task pass while honouring the contracts. Do not add public surface the
> contract does not name. Do not change tests except where the task says so verbatim.

**Goal:** Three independent improvements taken from a comparison with
[githubnext/projections](https://github.com/githubnext/projections): (A) this repository's
own component map as a verify gate, (B) a caller-impact classification on touched
contracts, (C) a regression test that indexing is repeatable.

**Architecture:** (B) reads the type-checker signature that SCIP indexers already
store per symbol (`SymbolInformation.documentation[0]`), carries it on bound symbols and
compares base with head. (A) commits `component-map.json` and runs the existing
`srev map check` from a harness script. (C) is a real-indexer test and adds no product code.

**Tech stack:** as in the repository (Node >= 22.13, pnpm, Vitest, scip-typescript).

**Delegate:** `implementer` agent, data class `public` (the repository is public, MIT).
Task A1 is a modelling task and goes to a Claude subagent with the `component-map` skill.

**Branch:** `feat/projections-lessons`, cut from `fix/windows-support` so that every gate
runs on Windows. Tracks A, B and C touch disjoint files, are each mergeable alone, and can
run in parallel worktrees. Order inside a track is fixed.

---

## Decisions

1. **Signatures come from the index, not from a parser of ours.** Verified on
   scip-typescript 2026-12-03: `documentation[0]` is a fenced code block (three backticks
   and `ts`, the declaration, three backticks) holding for example
   `function getJob(id: number, opts?: { deep?: boolean | undefined; }): Job`; inferred
   return types are included. scip-python stores `def f(a: int) -> str:` the same way
   with the language `python`.
   `Index.toObject` already decodes the field; only our TypeScript types leave it out.
2. **Impact is a claim about what we can see, not a proof.** A changed signature is
   reported as `signature` ("callers may break"), never as `breaking`: an added optional
   parameter changes the text and breaks nobody. Only a lost binding is `breaking`.
3. **Signature differences count only in changed files.** The base is indexed in a clone
   that can resolve packages differently, so the type checker can print another type for
   untouched code. The same guard exists for call sites (`siteGuard` in `map/change.ts`).
   A signature is compared only when the binding's base file or head file is in the diff.
4. **Old stored maps stay readable.** `signature` on a binding and `impact` / `signatures`
   on a touched contract are optional for readers (web, CLI). A missing signature on
   either side means "not compared".
5. **The map gate never touches a developer's hub.** It runs the built CLI with its own
   temporary `SREV_DATA_DIR` and shuts its hub down in every outcome.
6. **Rejected from Projections:** the extractor/comparator/renderer plugin model, the CEL
   rule engine, sandboxed renderers, change-emphasis animation, a NestJS DI view.

## File structure

| Path | Role | Track | Created/Modified |
|---|---|---|---|
| `packages/server/src/graph/references.ts` | `SymbolDef.signature`, `signatureOf` | B1 | modified |
| `packages/server/src/graph/scip.ts` | `ScipSymbolInformation.documentation` type only | B1 | modified |
| `packages/server/src/map/types.ts` | `Binding.signature`, `TouchedContract` impact fields | B1, B2 | modified |
| `packages/server/src/map/bindings.ts` | copy the signature onto the binding | B1 | modified |
| `packages/server/src/map/change.ts` | classify touched contracts | B2 | modified |
| `packages/server/test/references.test.ts` | signature tests | B1 | modified |
| `packages/server/test/map-change.test.ts` | impact tests | B1, B2 | modified |
| `packages/skill/src/map.ts`, `packages/skill/test/map.test.ts` | CLI output | B3 | modified |
| `packages/web/src/map/types.ts`, `MapPanel.tsx`, `packages/web/test/MapPage.test.tsx`, `map-fixture.ts` | page output | B3 | modified |
| `docs/component-map.md` | "Contract touched" row and impact table | B3 | modified |
| `plugin/`, `plugins/structured-review/` | regenerated bundles | B3 | regenerated |
| `component-map.json` (+ linked files if split) | this repository's map | A1 | created |
| `scripts/harness/check-map.mjs` | the gate | A2 | created |
| `tests/harness/check-map.test.mjs` | gate tests | A2 | created |
| `scripts/harness/verify.mjs`, `tests/harness/cli-gates.test.mjs`, `package.json` | register `map:check` | A2 | modified |
| `docs/harness.md`, `AGENTS.md` | document the gate and the map-update duty | A2 | modified |
| `packages/server/test/scip-determinism.test.ts` | repeatability test | C1 | created |

---

## Track B — caller impact on touched contracts

### Task B1: signatures on definitions and bindings

**Files:** `packages/server/src/graph/references.ts`, `packages/server/src/graph/scip.ts`
(type only), `packages/server/src/map/types.ts`, `packages/server/src/map/bindings.ts`;
tests in `packages/server/test/references.test.ts` and `packages/server/test/map-change.test.ts`.

**Contract:**

```ts
// graph/references.ts
export interface SymbolDef {
  // ...existing fields
  /** The indexer's printed declaration (type-checker signature), whitespace collapsed. */
  signature?: string;
}
export interface IndexedDocument {
  // symbols[] entries gain:  documentation?: string[]
}
/** The declaration inside the first documentation entry when that entry is a fenced
 *  code block; runs of whitespace become one space. Undefined otherwise. */
export function signatureOf(documentation: string[] | undefined): string | undefined;

// map/types.ts
export interface Binding {
  // ...existing fields
  /** The bound definition's signature, when the indexer records one. */
  signature?: string;
}
```

**Failing tests** — append to `packages/server/test/references.test.ts` (add `signatureOf`
to the existing import):

```ts
describe("definition signatures", () => {
  const FENCE = "`".repeat(3);
  const fenced = (language: string, code: string) => [FENCE + language, code, FENCE].join("\n");
  const doc = (documentation?: string[]): IndexedDocument => ({
    file: "src/store/jobs.ts",
    occurrences: [{ symbol: GET_JOB, symbolRoles: 1, range: [0, 16, 22], enclosingRange: [0, 0, 2, 1] }],
    symbols: [{ symbol: GET_JOB, ...(documentation ? { documentation } : {}) }],
  });
  const signature = (d: IndexedDocument) =>
    buildReferenceIndex([d], () => undefined, []).definitions.get(GET_JOB)?.signature;

  it("takes the declaration from the indexer's first documentation block", () => {
    const hover = fenced("ts", "function getJob(id: number,\n    opts?: { deep?: boolean | undefined; }): Job");
    expect(signature(doc([hover, "Reads a job."]))).toBe(
      "function getJob(id: number, opts?: { deep?: boolean | undefined; }): Job",
    );
  });

  it("reads a Python declaration the same way", () => {
    expect(signatureOf([fenced("python", "def greet(name: str) -> str:")])).toBe("def greet(name: str) -> str:");
  });

  it("records no signature when the first entry is prose or missing", () => {
    expect(signature(doc(["Reads a job."]))).toBeUndefined();
    expect(signature(doc())).toBeUndefined();
    expect(signatureOf([])).toBeUndefined();
    expect("signature" in buildReferenceIndex([doc()], () => undefined, []).definitions.get(GET_JOB)!).toBe(false);
  });
});
```

In `packages/server/test/map-change.test.ts`, apply this patch to the fixture helper
(a fourth, optional tuple element) and add the test:

```ts
type Def = [file: string, name: string, line: number, signature?: string];
// inside index():
for (const [file, name, line, signature] of defs)
  definitions.set(S(file, name), {
    symbol: S(file, name),
    file,
    line,
    name,
    kind: "function",
    ...(signature ? { signature } : {}),
  });
```

```ts
const BEFORE = "function getJob(id: number): Job";
/** DEFS with a signature on getJob, plus extra definitions. */
const signed = (getJob: string, extra: Def[] = []): Def[] => [
  ["src/store/jobs.ts", "getJob", 1, getJob],
  ...DEFS.filter((d) => d[1] !== "getJob"),
  ...extra,
];

describe("bindings carry signatures", () => {
  it("stores the bound definition's signature on the binding, and none when the index has none", () => {
    const { map } = checkMap(MODEL, index(BASE_REFS, signed(BEFORE)), () => true);
    const binding = (id: string) => map.interfaces.find((i) => i.id === id)!.bindings[0]!;
    expect(binding("reads").signature).toBe(BEFORE);
    expect("signature" in binding("writes")).toBe(false);
  });
});
```

**Non-obvious constraints:**
- `exactOptionalPropertyTypes`-style spreading is the repo's habit (`...(end ? { endLine: end } : {})`); follow it so absent signatures are absent keys, not `undefined` values.
- The signature of a definition comes from the `symbols` entry of the document that
  defines it; index the entries by symbol once, do not scan per definition.
- `scip.ts` line ~925 already passes `document.symbols` through; only the
  `ScipSymbolInformation` interface needs `documentation?: string[]`.

**Delegation prompt:**

> Implement Task B1 of `docs/superpowers/plans/2026-12-03-projections-lessons.md`. Add the
> tests exactly as written, see them fail, then make them pass. Allowed files: the four
> source files and two test files the task lists. Validate with
> `pnpm vitest run packages/server/test/references.test.ts packages/server/test/map-change.test.ts`
> and `pnpm typecheck`. End with a COMPLETION REPORT.

**Steps:**
- [ ] Add tests; `pnpm vitest run packages/server/test/references.test.ts packages/server/test/map-change.test.ts` → the 4 new tests fail (missing export / missing property).
- [ ] Dispatch the delegate.
- [ ] Review the diff: only the listed files; no signature parsing beyond `signatureOf`.
- [ ] Same command → all pass; `pnpm typecheck` clean.
- [ ] Commit: `feat(map): bound symbols carry the indexer's signature`.

### Task B2: classify a touched contract's impact

**Files:** `packages/server/src/map/types.ts`, `packages/server/src/map/change.ts`;
test `packages/server/test/map-change.test.ts`.

**Contract:**

```ts
// map/types.ts
/** The strongest effect on callers that the two indexes show:
 *  breaking  – a symbol bound at the base is no longer bound
 *  signature – a bound symbol's signature differs; callers may break
 *  additive  – only new bound symbols
 *  internal  – only bodies changed; signatures are intact or not recorded
 *  unknown   – only a cross-process interface's evidence file changed */
export type ContractImpact = "breaking" | "signature" | "additive" | "internal" | "unknown";

export interface TouchedContract {
  interface: string;
  reasons: ("body" | "binding-lost" | "signature" | "binding-added" | "evidence")[];
  /** Symbols behind the reasons, in reason order, each once. */
  symbols: string[];
  impact: ContractImpact;
  /** Bound symbols whose signature differs between base and head. */
  signatures: { symbol: string; before: string; after: string }[];
}
```

Rules (prose; the delegate writes the code):
- Reasons are emitted in the order of the union above. `binding-added`: a head binding
  whose name no base binding of that interface has. `signature`: same name on both
  sides, both signatures recorded, texts differ, and the base or head file of the
  binding is in the change's files (Decision 3).
- `impact` is the first that applies: `breaking` (binding-lost), `signature`,
  `additive` (binding-added), `internal` (body), `unknown`.
- An interface with no reason is not listed, as today.

**Existing assertions to update** (verbatim replacements in `map-change.test.ts`):

```ts
// rename test
expect(change.touched).toEqual([
  { interface: "reads", reasons: ["binding-lost"], symbols: ["getJob"], impact: "breaking", signatures: [] },
]);
// body test
expect(change.touched).toEqual([
  { interface: "reads", reasons: ["body"], symbols: ["getJob"], impact: "internal", signatures: [] },
  { interface: "writes", reasons: ["body"], symbols: ["saveJob"], impact: "internal", signatures: [] },
]);
// line-inside-the-definition test
expect(change.touched).toEqual([
  { interface: "writes", reasons: ["body"], symbols: ["saveJob"], impact: "internal", signatures: [] },
]);
// evidence test
expect(change.touched).toEqual([
  { interface: "hook", reasons: ["evidence"], symbols: [], impact: "unknown", signatures: [] },
]);
```

**Failing tests** — append to `map-change.test.ts` (uses `BEFORE` and `signed` from B1):

```ts
describe("compareVersions contract impact", () => {
  const AFTER = "function getJob(id: string): Job";
  const base = checkMap(MODEL, index(BASE_REFS, signed(BEFORE)), () => true);
  const against = (head: ReferenceIndex, over: Partial<ChangeInput> = {}) =>
    compareVersions(
      {
        model: base.model,
        base: base.map,
        head,
        nodes: [],
        files: CHANGED_CODE,
        changedLines: () => [],
        fileExists: () => true,
        ...over,
      },
      "abc123",
    );

  it("reports a bound symbol whose signature differs", () => {
    expect(against(index(BASE_REFS, signed(AFTER))).touched).toEqual([
      {
        interface: "reads",
        reasons: ["signature"],
        symbols: ["getJob"],
        impact: "signature",
        signatures: [{ symbol: "getJob", before: BEFORE, after: AFTER }],
      },
    ]);
  });

  it("lists a symbol once when its body and its signature changed", () => {
    const change = against(index(BASE_REFS, signed(AFTER)), {
      changedLines: (file) => (file === "src/store/jobs.ts" ? [{ start: 1, end: 1 }] : []),
    });
    expect(change.touched).toEqual([
      expect.objectContaining({ interface: "reads", reasons: ["body", "signature"], symbols: ["getJob"], impact: "signature" }),
    ]);
  });

  it("ignores a signature difference in a file the change did not touch", () => {
    const change = against(index(BASE_REFS, signed(AFTER)), { files: [{ path: "src/core/run.ts", status: "modified" }] });
    expect(change.touched).toEqual([]);
  });

  it("does not compare when one side has no signature", () => {
    expect(against(index(BASE_REFS)).touched).toEqual([]);
    expect(compare({ head: index(BASE_REFS, signed(AFTER)) }).touched).toEqual([]);
  });

  it("is quiet when the signature is the same", () => {
    expect(against(index(BASE_REFS, signed(BEFORE))).touched).toEqual([]);
  });
});

describe("compareVersions contract impact with a wildcard binding", () => {
    const READER: Def[] = [
      ["src/store/jobs.ts", "JobReader", 10],
      ["src/store/jobs.ts", "JobReader#find", 11],
    ];
    const LIST: Def = ["src/store/jobs.ts", "JobReader#list", 12];
    const model = {
      ...MODEL,
      interfaces: MODEL.interfaces.map((i) => (i.id === "reads" ? { ...i, bind: ["getJob", "JobReader#*"] } : i)),
    };
    const wide = checkMap(model, index(BASE_REFS, [...DEFS, ...READER]), () => true);
    const head = (defs: Def[]) =>
      compareVersions(
        {
          model: wide.model,
          base: wide.map,
          head: index(BASE_REFS, defs),
          nodes: [],
          files: CHANGED_CODE,
          changedLines: () => [],
          fileExists: () => true,
        },
        "abc123",
      ).touched;

    it("calls a contract additive when it only gains bound symbols", () => {
      expect(head([...DEFS, ...READER, LIST])).toEqual([
        { interface: "reads", reasons: ["binding-added"], symbols: ["JobReader#list"], impact: "additive", signatures: [] },
      ]);
    });

    it("calls it breaking when a bound symbol is gone, whatever else was added", () => {
      expect(head([...DEFS, READER[0]!, LIST])).toEqual([
        {
          interface: "reads",
          reasons: ["binding-lost", "binding-added"],
          symbols: ["JobReader#find", "JobReader#list"],
          impact: "breaking",
          signatures: [],
        },
      ]);
    });
});
```

**Non-obvious constraints:**
- `touched()` in `change.ts` must stay under the repo's complexity limits (`pnpm lint`);
  split it into small functions at one level of abstraction (Q-ABSTRACTION in `docs/harness.md`).
- The first `compareVersions` test in the file asserts the whole `MapChange` with
  `touched: []`; it must stay green untouched.
- Mutation testing does not select `change.ts`; changed-line coverage (`pnpm coverage:check`) does apply.

**Delegation prompt:**

> Implement Task B2 of `docs/superpowers/plans/2026-12-03-projections-lessons.md` (B1 is
> merged in your worktree). Update the three existing assertions exactly as given, add
> the new tests exactly as written, see them fail, make them pass. Allowed files:
> `packages/server/src/map/types.ts`, `packages/server/src/map/change.ts`,
> `packages/server/test/map-change.test.ts`. Validate with
> `pnpm vitest run packages/server/test/map-change.test.ts && pnpm typecheck && pnpm lint`.
> Other packages will fail typecheck only if you rename fields; do not rename. End with a COMPLETION REPORT.

**Steps:**
- [ ] Update assertions, add tests → new tests fail, three updated ones fail on missing fields.
- [ ] Dispatch; review diff (rules above; no source parsing; guard from Decision 3 present).
- [ ] `pnpm vitest run packages/server/test/map-change.test.ts && pnpm typecheck && pnpm lint` → green.
- [ ] Commit: `feat(map): a touched contract says how it affects callers`.

### Task B3: show the impact (CLI, page, docs, bundles)

**Files:** `packages/skill/src/map.ts`, `packages/skill/test/map.test.ts`,
`packages/web/src/map/types.ts`, `packages/web/src/map/MapPanel.tsx`,
`packages/web/test/map-fixture.ts`, `packages/web/test/MapPage.test.tsx`,
`docs/component-map.md`, regenerated `plugin/` and `plugins/structured-review/`.

**Contract:** one wording, used by the CLI and the page (each package keeps its own copy;
the packages share no code):

| `impact` | label |
|---|---|
| `breaking` | `breaks callers` |
| `signature` | `signature changed` |
| `additive` | `additive` |
| `internal` | `internal` |
| `unknown` | `effect unknown` |

```ts
// packages/skill/src/map.ts — MapChangeSummary["touched"][number] becomes
{ interface: string; reasons: string[]; symbols: string[];
  impact?: string; signatures?: { symbol: string; before: string; after: string }[] }
// packages/web/src/map/types.ts — TouchedContract gains the same two optional fields,
// with reasons widened to the five values of Task B2.
```

CLI line: `  contract touched: <id> [<label>] (<reasons>: <symbols>)`, followed by one
line per signature `    <symbol>: <before> -> <after>`. Without `impact` the line is
exactly today's.

Page: the list line reads `Contract touched: <b>Name</b> — <label> (<reasons>: <symbols>)`;
the interface panel sentence reads `Contract touched in this change — <label> (<reasons>: <symbols>).`
and lists each signature as `before` / `after` in `<code>` elements. Without `impact`
both read as today.

**Failing tests** — append to `packages/skill/test/map.test.ts`:

```ts
describe("prettyChange contract impact", () => {
  const change = (touched: MapChangeSummary["touched"]): MapChangeSummary => ({
    baseSha: "abc1234def",
    components: [],
    addedComponents: [],
    removedComponents: [],
    crossings: [],
    surfaces: [],
    touched,
    unmapped: [],
  });

  it("prints the impact and each changed signature", () => {
    const lines = prettyChange(
      change([
        {
          interface: "reads",
          reasons: ["signature"],
          symbols: ["getJob"],
          impact: "signature",
          signatures: [{ symbol: "getJob", before: "function getJob(id: number): Job", after: "function getJob(id: string): Job" }],
        },
        { interface: "writes", reasons: ["binding-lost"], symbols: ["saveJob"], impact: "breaking", signatures: [] },
      ]),
    ).split("\n");
    expect(lines).toContain("  contract touched: reads [signature changed] (signature: getJob)");
    expect(lines).toContain("    getJob: function getJob(id: number): Job -> function getJob(id: string): Job");
    expect(lines).toContain("  contract touched: writes [breaks callers] (binding-lost: saveJob)");
  });

  it("prints a contract stored before impacts as before", () => {
    expect(prettyChange(change([{ interface: "reads", reasons: ["body"], symbols: ["getJob"] }]))).toContain(
      "  contract touched: reads (body: getJob)",
    );
  });
});
```

(Import `type MapChangeSummary` in that test file if it is not imported yet.)

Web: in `packages/web/test/map-fixture.ts` change the fixture's touched entry to

```ts
touched: [
  {
    interface: "reads",
    reasons: ["body", "signature"],
    symbols: ["getJob"],
    impact: "signature",
    signatures: [{ symbol: "getJob", before: "function getJob(id: number): Job", after: "function getJob(id: string): Job" }],
  },
],
```

and in `packages/web/test/MapPage.test.tsx` replace the assertion at the
`Contract touched: Read models` click with

```ts
fireEvent.click(line(/^Contract touched: Read models — signature changed/));
expect(panel().textContent).toContain("Contract touched in this change — signature changed (body, signature: getJob).");
expect(panel().textContent).toContain("function getJob(id: string): Job");
```

**Docs:** in `docs/component-map.md`, extend the "Contract touched" row and add the
impact table (the five rows of `ContractImpact` with the doc comments of Task B2 as
meanings) plus one sentence each for Decisions 2 and 3.

**Delegation prompt:**

> Implement Task B3 of `docs/superpowers/plans/2026-12-03-projections-lessons.md` (B1 and
> B2 are in your worktree). Add/replace the tests exactly as written, make them pass,
> update `docs/component-map.md`, then run `pnpm build && pnpm build:plugin` and include
> the regenerated bundles. Allowed files: those the task lists. Validate with
> `pnpm vitest run packages/skill/test/map.test.ts packages/web/test/MapPage.test.tsx && pnpm typecheck && pnpm lint && pnpm format:check && pnpm plugin:check`.
> End with a COMPLETION REPORT.

**Steps:**
- [ ] Add tests → fail. Dispatch. Review diff (labels match the table; old maps render as before).
- [ ] Validation command green.
- [ ] Commit: `feat(map): the CLI and the page show a touched contract's impact`.
- [ ] Orchestrator: `pnpm verify` on Windows.

---

## Track A — this repository's map as a verify gate

### Task A1: model the repository (Claude subagent, `component-map` skill)

Not a contract-and-tests task: the deliverable is a model the hub's own check accepts.

- Build with `pnpm build`, then follow `packages/skill/component-map.md` against this
  repository: `srev serve`, `srev session create --branch HEAD --base empty`,
  `srev map evidence`, iterate `srev map check --session <id> --model <file>` until it passes.
- Sources of responsibilities: `docs/architecture.md`, `docs/review-model.md`,
  `docs/component-map.md`, `AGENTS.md` ("Conventions": the web UI goes through the
  server; skill and server are separate; providers behind `GraphProvider`).
- Save the accepted model as `component-map.json` at the repository root. Keep it to
  two levels (packages, then their main parts) so routine changes rarely need a map edit.
- Record architecture faults the check exposes as `undeclared` entries with a reason;
  do not edit product code. List them in the report.

**Acceptance:** `srev map check --session <id>` (no `--model`) exits 0;
`pnpm format:check` passes (the file is under `*.json`). Report: component and interface
counts, undeclared entries, index gaps, wall time of the check.

- [ ] Dispatch Claude subagent. - [ ] Review the model's names against the docs. - [ ] Commit: `docs(map): this repository commits its component map`.

### Task A2: the gate

**Files:** create `scripts/harness/check-map.mjs`, `tests/harness/check-map.test.mjs`;
modify `scripts/harness/verify.mjs`, `tests/harness/cli-gates.test.mjs`, `package.json`,
`docs/harness.md`, `AGENTS.md`.

**Contract:**

```js
// scripts/harness/check-map.mjs
/**
 * Checks the committed component map against the working tree.
 * `srev(args)` runs the built CLI (packages/skill/dist/cli.js) and returns
 * { status: number, stdout: string }. Returns 0 when the map passes, 1 when the
 * check reports issues, 2 when the gate cannot run (no map file, hub or session failed).
 * The hub it started is shut down in every outcome after a successful `serve`.
 */
export async function checkMapMain({ root, srev = builtCli(root), exists = existsSync, log = console.log, error = console.error }) {}

/** Default runner: node <root>/packages/skill/dist/cli.js with a temporary SREV_DATA_DIR. */
export function builtCli(root, { spawn = spawnSync, env = process.env } = {}) {}

/** Runs checkMapMain when the file is the entry point (same shape as securityCli in scripts/security/run.mjs). */
export async function checkMapCli({ metaUrl = import.meta.url, argv = process.argv, root = process.cwd(), main = checkMapMain } = {}) {}
```

`package.json`: `"map:check": "node scripts/harness/check-map.mjs"`.
`verificationNames`: insert `"map:check"` directly after `"plugin:check"`; update
`standardNames` in `tests/harness/cli-gates.test.mjs` the same way.

**Failing tests** — `tests/harness/check-map.test.mjs`:

```js
import { describe, expect, it, vi } from "vitest";
import { checkMapMain } from "../../scripts/harness/check-map.mjs";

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
  return checkMapMain({ root: "/repo", srev, exists: () => true, log, error, ...extra }).then((code) => ({ code, log, error }));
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
});
```

**Non-obvious constraints:**
- Read `docs/cli-and-configuration.md` for the exact `serve` / `shutdown` flags, the
  port option and `SREV_DATA_DIR`; pick a free port so a developer's hub on the default
  port is never reused or stopped (Decision 5). Remove the temporary data directory afterwards.
- Windows: spawn `process.execPath` with the CLI path and `windowsHide: true`; no shell.
- `builtCli` and `checkMapCli` need tests too: `scripts/harness/*.mjs` is under
  changed-line coverage (`pnpm coverage:check`). Follow `tests/harness/security-run.test.mjs`
  (injected `spawn`, `metaUrl`/`argv`) and keep branches platform-independent.
- `docs/harness.md`: add `map:check` to "Commands and policies" and "Accepted controls
  and evidence". `AGENTS.md` "Quality checks": a change that adds a call across mapped
  parts must update `component-map.json` in the same change.

**Delegation prompt:**

> Implement Task A2 of `docs/superpowers/plans/2026-12-03-projections-lessons.md`. Add the
> tests exactly as written plus tests for `builtCli` and `checkMapCli`, then implement.
> Allowed files: those the task lists. Validate with
> `pnpm test:harness && pnpm typecheck && pnpm lint && pnpm format:check && pnpm build && pnpm map:check`.
> End with a COMPLETION REPORT that includes the wall time of `pnpm map:check`.

**Steps:**
- [ ] Add tests → fail (module missing). Dispatch. Review diff.
- [ ] Validation command green; `pnpm map:check` prints `Component map: PASS`.
- [ ] Negative probe by the orchestrator: add a call across two mapped parts in a scratch edit → `pnpm map:check` exits 1; revert.
- [ ] Commit: `feat(harness): the committed component map is a verify gate`.
- [ ] Orchestrator: `pnpm verify` on Windows. CI needs no workflow change (`pnpm verify` runs it; indexers are installed).

---

## Track C — indexing is repeatable

### Task C1: two independent runs give the same index (orchestrator, no delegate)

**File:** create `packages/server/test/scip-determinism.test.ts`. The test is the whole
task; a delegate is dispatched only if it fails.

```ts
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
  write(`${pkg}/src/store.ts`, "export interface Job { id: number }\nexport function getJob(id: number): Job {\n  return { id };\n}\n");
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
```

**Notes:** each `ScipGraphProvider` has its own job cache, so the two runs are
independent. If the test is unstable, the fix belongs in `references.ts` /
`scip.ts` (sort where order comes from a `Map`/`Set` or from job completion), never in
the test's `canonical`.

**Steps:**
- [ ] Add the file; run it three times: `pnpm vitest run packages/server/test/scip-determinism.test.ts`.
- [ ] Stable → commit `test(scip): two independent runs give the same reference index`. Unstable → dispatch a delegate with the diff of the two outputs and the note above.
- [ ] Add one line to `docs/indexing-follow-ups.md`: Java, C# and Python are not covered by this test.

---

## Finish

- [ ] `pnpm verify` green on Windows with all three tracks merged into `feat/projections-lessons`.
- [ ] `superpowers-delegated:measuring-delegation-leverage` on the delegate commits.
- [ ] `pre-pr-review` before any PR; pushing and opening a PR are the user's call.
