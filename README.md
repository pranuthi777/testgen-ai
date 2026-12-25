# TestGenAI

**AI-written tests can lie. TestGenAI makes every test prove itself.**

[![CI](https://github.com/pranuthi777/testgen-ai/actions/workflows/testgen.yml/badge.svg)](https://github.com/pranuthi777/testgen-ai/actions/workflows/testgen.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D18-brightgreen.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6.svg)](tsconfig.json)
[![Playwright](https://img.shields.io/badge/Playwright-E2E-2EAD33.svg)](playwright.config.ts)
[![MCP](https://img.shields.io/badge/MCP-Server-8A2BE2.svg)](src/mcp-server.ts)

🎬 **Demo video (2:49):** [docs/demo.mp4](docs/demo.mp4) · Works as a **standalone CLI**, **GitHub Action**, or **MCP server** (OpenAI Codex, Claude Code, Cursor, Cline, IBM Bob)

A green test suite is not the same as a useful one. Our first version generated **63 passing Playwright tests** that caught only **3 of 28** planted bugs. TestGenAI turns a React component plus a plain-English user story into deterministic Playwright tests — and uses **automatic mutation testing** (`testgen verify`) to refuse to trust any test, AI-written or human-written, until that test actually catches a bug.

| Layer | What it does | How it runs |
| --- | --- | --- |
| **1. Generate** | Reads the component's JSX and the story's acceptance criteria. Each criterion becomes a named-rule assertion, or an honest `test.fixme()` when no rule can prove it. | Static analysis + 57 named rules — no LLM, deterministic |
| **2. Audit** | Reviews generated tests against the story, flags wrong assertions, triages surviving mutants, and fills pending gaps. | Any MCP-compatible coding agent (Codex, Claude Code, Cursor, Cline, IBM Bob) or a human |
| **3. Prove** | `testgen verify` mutates the component automatically (callbacks skipped, conditions inverted, guards removed, off-by-one…) and re-runs the suite. Passing tests that catch nothing are **unproven**; tests whose title names behavior a surviving mutant removed are **🚩 suspect**. | Standalone CLI, MCP tool, or composite GitHub Action |

---

## Quick start

```bash
git clone https://github.com/pranuthi777/testgen-ai.git && cd testgen-ai
npm install
npx playwright install chromium

# 1. Generate a deterministic spec from a React component + user story
npm run testgen -- examples/Toggle.tsx examples/Toggle.story.md

# 2. Run the generated Playwright spec
npx playwright test tests/e2e/Toggle.spec.ts

# 3. Prove the tests with mutation testing (the lie detector)
npx ts-node src/cli.ts verify Toggle

# 4. Preview derived mutants instantly (no browser required)
npx ts-node --transpile-only src/cli.ts verify Toggle --dry-run

# 5. Build the interactive HTML report dashboard
npx ts-node src/cli.ts report reports/index.html
```

### Use `testgen verify` on any React + Playwright project

You don't have to adopt TestGenAI's generator to use the mutation lie detector:

```bash
# Inspect mutants on any React component without running tests
npx ts-node src/cli.ts verify MyModal --file ../app/src/MyModal.tsx --dry-run

# Run your own Playwright command against each derived mutant
npx ts-node src/cli.ts verify MyModal \
  --file ../app/src/MyModal.tsx \
  --spec ../app/tests/MyModal.spec.ts \
  --max 20 \
  --test-cmd "npx playwright test tests/MyModal.spec.ts --reporter=json" \
  --fail-on-suspect \
  --out reports/verify-MyModal.json
```

> **Note:** `testgen verify` temporarily edits the target component file to apply each mutant and always restores it in a `finally` block (and on `SIGINT`/`SIGTERM`/`SIGHUP`). Commit or stash local changes before running it.

### Verify an external React project with Playwright Component Testing

Build TestGenAI with `npm run build` in its checkout. Then **change into the
React project**. The example assumes a sibling checkout named `testgen-ai`
and an existing Playwright CT setup. Adjust the paths to your project.

Use `defineConfig`, `test` and `expect` from `@playwright/experimental-ct-react`.
The CT config's `testDir` must include the spec (here, `./src`). Keep the
CT mounting page at `playwright/index.html`. Check the spec on its own first:

```bash
npx playwright test -c playwright-ct.config.ts src/Badge.spec.tsx

node ../testgen-ai/dist/cli.js verify Badge \
  --file src/Badge.tsx \
  --spec src/Badge.spec.tsx \
  --max 2 \
  --test-cmd "npx playwright test -c playwright-ct.config.ts src/Badge.spec.tsx --reporter=json --output=ct-artifacts" \
  --out reports/verify-Badge.json
```

TestGenAI runs `--test-cmd` as written for the baseline and each mutant.
Include the spec in that command even when you pass `--spec`. On each run
TestGenAI sets `PLAYWRIGHT_JSON_OUTPUT_NAME` to the absolute path where it
will read Playwright's JSON report. Let the JSON reporter write there,
including when a test fails. A wrapper must forward the environment variable.
Printing JSON to stdout or overriding the reporter's output file can leave
the verifier with no test results.

`--output=ct-artifacts` keeps Playwright's temporary files separate from the
JSON report. `--out` saves TestGenAI's final mutation report. Check that the
baseline shows your passing tests before interpreting the mutation score.

### GitHub Action

```yaml
- uses: pranuthi777/testgen-ai@v0.2.0
  with:
    component: Counter
    test-dir: tests/r4
    max-mutants: 24
    fail-on-suspect: true
```

See [`action.yml`](action.yml) for all inputs and outputs.

---

## Use with any MCP coding agent

`src/mcp-server.ts` is a standard stdio **Model Context Protocol** server exposing four tools:

- `testgen_analyze` — inspect props, state, callbacks, `data-testid`s, and fixture variants
- `testgen_generate` — turn a component + `.story.md` into a deterministic Playwright spec
- `testgen_run` — run the generated spec and return a structured summary
- `testgen_verify` — mutate the component and return killed/survived mutants, unproven tests, and 🚩 suspects

It reloads rules on every call, prints the commit SHA of the active rules, streams progress notifications during long Playwright runs, and cleans up the local Vite harness on exit.

### Example MCP config (Claude Code, Cursor, Cline, IBM Bob, Codex)

```json
{
  "mcpServers": {
    "testgen-ai": {
      "command": "npx",
      "args": ["ts-node", "--transpile-only", "src/mcp-server.ts"],
      "env": {
        "TESTGEN_ROOT": "/absolute/path/to/testgen-ai"
      }
    }
  }
}
```

For OpenAI Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.testgen-ai]
command = "npx"
args = ["ts-node", "--transpile-only", "src/mcp-server.ts"]
env = { TESTGEN_ROOT = "/absolute/path/to/testgen-ai" }
```

Verify all MCP tools locally with:

```bash
npm run mcp:smoke
```

---

## What we measured

Every number below comes from a committed report in `reports/` or a committed test file. Nothing is estimated.

### 1. Green is not the same as useful

| Suite | Tests passing | Planted bugs caught |
| --- | --- | --- |
| v1 generator (`tests/e2e-baseline/`) | 63 | **3 / 28** |
| Current generator, the same 28 bugs | 201 | **27 / 28** |
| Current generator, all 47 bugs (17 components) | 201 | **41 / 47** |
| + Agent gap tests (`tests/bob/`) | 201 + 83 | **46 / 47** |

Planted bugs are hand-written in `scripts/mutation-check.ts` (`npm run mutation`).

### 2. Blind rounds: the generator on components it has never seen

For each round, we froze the rules (git tags `heldout-freeze` … `heldout-freeze-5` for rounds 2–6; round 1 ran before any rule change). An agent then wrote a new component and story without opening `src/` or `tests/` (rounds 3–6 ran in the restricted Test Engineer mode, which can only edit components, stories, and fixtures), and we committed the generated spec unedited before making any fix. Afterwards we fixed each fault *generically* and verified that every other spec regenerated byte-identical.

| Round | Component | Correct | Pending (honest `fixme`) | Flawed | After generic fixes |
| --- | --- | --- | --- | --- | --- |
| R1 | Toggle | 3 / 10 | 7 | 0 | 10 / 10 |
| R2 | Rating | 4 / 12 | 7 | 1 | 10 / 12 |
| R3 | Alert | 1 / 11 | 7 | 3 | 11 / 11 |
| R4 | Counter | 0 / 10 | 6 | 4 | 10 / 10, and one test found a **real bug** (§5) |
| R5 | CharTextarea | 0 / 12 | 8 | 4 | 11 / 12 |
| R6 | SearchBox | 1 / 12 | 6 | 5, all **failing** (none green) | 11 / 12 |

These are not flattering numbers, and that is the point. On unseen code, a rule-based generator (like an LLM) will sometimes write tests that check the wrong thing. **All 17 flawed tests were flagged during audit.** That result is why layers 2 and 3 exist.

Round 6 also surfaced a subtle MCP bug: a long-lived server had served rules from before the freeze. Regenerated with the frozen tag, round 6 is 2 correct / 6 pending / 4 flawed; `reports/heldout.json` records both. The server now reloads rules on every call and prints the commit SHA they came from.

### 3. The lie detector

Here is round 4's unedited Counter suite run through `testgen verify`:

```text
$ TESTGEN_MAX_MUTANTS=24 npx ts-node src/cli.ts verify Counter tests/r4
   3/24 mutants killed
   🚩 2 passing test(s) claim something a surviving mutant deleted:
      - "The increment button is disabled when the value reaches the maximum" says "maximum", but still passes with `max` removed (mutant #8, guard removed, line 41)
      - "The decrement button is disabled when the value reaches the minimum" says "minimum", but still passes with `min` removed (mutant #6, guard removed, line 36)
```

Those are exactly the two tests that lied: both were green, and neither checked what its title claimed (they load the fully *disabled* counter, so the button is disabled for the wrong reason). No human had to read them.

#### Every generated suite, proven, then completed

`testgen verify` across all 17 generated suites (up to 20 auto-derived mutants each, 13 mutation operators), followed by parallel-subagent mutant triage writing gap tests in `tests/bob/`:

| Component | Generated suite | + Agent tests | Unproven tests | 🚩 Suspects |
| --- | --- | --- | --- | --- |
| Accordion | 6 / 9 | **9 / 9** | 3 | 0 |
| Alert | 9 / 9 | – | 1 | 0 |
| Button | 5 / 5 | – | 0 | 0 |
| CharTextarea | 13 / 20 | **14 / 20** | 1 | 1 |
| Counter | 11 / 20 | **12 / 20** | 1 | 1 |
| DataTable | 17 / 20 | **20 / 20** | 2 | 1 |
| Dropdown | 14 / 18 | **17 / 18** | 2 | 1 |
| FileUpload | 16 / 20 | **20 / 20** | 2 | 0 |
| LoginForm | 15 / 16 | **16 / 16** | 1 | 0 |
| Modal | 13 / 13 | – | 2 | 0 |
| Pagination | 12 / 20 | **18 / 20** | 5 | 0 |
| Rating | 11 / 20 | **15 / 20** | 2 | 1 |
| SearchBox | 19 / 20 | **20 / 20** | 2 | 0 |
| Stepper | 14 / 20 | **18 / 20** | 5 | 0 |
| Tabs | 8 / 10 | **10 / 10** | 8 | 1 |
| Toggle | 6 / 8 | **7 / 8** | 0 | 0 |
| Tooltip | 9 / 11 | **11 / 11** | 0 | 0 |
| **All 17** | **198 / 259** (76%) | **234 / 259** (90%) | 37 | 6 |

Of the 25 mutants that still survive, 13 change only CSS classes that no acceptance criterion mentions, and 8 remove guards already enforced elsewhere (for example the Counter's triple-guarded bounds). 4 remain open: two off-by-one comparisons in Stepper, a Pagination prop default, and a Dropdown state reset.

#### Who checks the lie detector? An independent audit does.

Every suspect raised by the detector was independently audited (`bob_sessions/10-triage-and-lie-detector-audit.md`):

| Verdict | Count | Notes |
| --- | --- | --- |
| **Real** | 3 | Both round-4 boundary tests, plus a tautological Dropdown filter test that searches for `""` with option labels removed |
| **False alarm** | 6 | e.g. title word `"aria-label"` matching visible `{label}` span |
| **Redundant** | 1 | Counter's triple-guarded bounds |

Two of the false alarms came from a changed prop *default* overridden by the test's fixture; the detector now ignores such mutants while keeping every real finding flagged.

### 4. Filling `test.fixme()` gaps

TestGenAI left 4 of Pagination's layout criteria as `test.fixme()`. We planted 4 layout bugs **before** asking an agent to write tests for them (`bob_sessions/06`):

| Suite | Layout bugs caught | All Pagination bugs |
| --- | --- | --- |
| Generated only | 1 / 4 | 3 / 6 |
| Agent tests only | **4 / 4** | 4 / 6 |
| Together | **4 / 4** | **6 / 6** |

### 5. A real bug, found by a generated test

After round 4 we added numeric-state rules (counters, quantity pickers). `numeric-clamp` performs boundary-value analysis automatically by picking the fixture whose step (3) does not divide the range (0–10). On the Counter written blind in round 4, that test failed:

```text
Error: expect(received).toBeLessThanOrEqual(expected)
Expected: <= 10
Received:    12
```

The counter went 9 → 12 past its maximum. After clamping the next value to `[min, max]` in `examples/Counter.tsx`, all 10/10 tests passed.

---

## How it works

```text
Component.tsx ─┐                     ┌─> named-rule assertion   (proved by a rule)
               ├─> JSX analysis ─────┤
Story.md ──────┘   + rule engine     └─> test.fixme('…')        (honest: "I can't prove this")
                        │
                        ▼
               Playwright spec  ──>  harness/ (Vite, ?component=X&variant=Y, fixtures,
                                              callbacks recorded on window.__calls)
                        │
                        ▼
               testgen verify  ──>  auto mutants ──> score, unproven tests, 🚩 suspects
```

Rules refuse rather than guess. `polarityOk` rejects an assertion whose direction contradicts the criterion ("does *not* call…"). `preconditionNamesVariant` refuses criteria whose precondition the harness can't set up. `enabledInVariant` refuses to click an element that the variant renders disabled.

---

## Reproduce every number

```bash
npm run test:unit                                                       # fast unit tests (no browser)
npm run testgen:all                                                     # regenerate specs (byte-identical)
npx playwright test                                                     # 201 passed, 23 skipped, 0 failed
npm run mutation                                                        # planted bugs -> reports/mutation-generated.json
TESTGEN_MAX_MUTANTS=24 npx ts-node src/cli.ts verify Counter tests/r4   # the lie detector example
TESTGEN_MAX_MUTANTS=20 npx ts-node src/cli.ts verify <Component>        # writes reports/verify-<Component>.json
npm run mcp:smoke                                                       # smoke-test every MCP tool
```

---

## Contributing & Roadmap

PRs, bug reports, and rule proposals are very welcome! Start with [`CONTRIBUTING.md`](CONTRIBUTING.md).

Areas we'd love help with:
- **More mutation operators** in `src/auto-mutate.ts` (e.g. array slice/filter mutations, async error branches, optional chaining removal)
- **Reducing lie-detector false alarms** in `findSuspects()` (with unit tests in `tests/unit/`)
- **Vitest / Playwright Component Testing adapter** so external projects don't need a custom Vite harness
- **PR comment formatter** (Markdown summary output for GitHub Actions)

---

## Limitations (honest)

- The generator is rule-based. On unseen components, most criteria come out as `test.fixme()` by design, so an agent or human fills the remaining gaps.
- `verify` mutants are generic source edits. A surviving mutant can be *equivalent* (no observable change), so a low score is a prompt to inspect, not a verdict.
- The suspect matcher compares title words to identifiers removed by a mutant. It catches tests that name behavior they don't verify, not tests with vague titles.
- React function components with inline JSX only; no class components or CSS-in-JS analysis yet.

---

## Project layout

```text
src/            generator, rule engine, verify (auto-mutate.ts), MCP server, HTML report
harness/        Vite app that mounts example components with fixtures
examples/       17 components + stories (6 written blind)
tests/e2e/      generated specs      tests/unit/  fast unit tests (node:test)
tests/bob/      agent gap tests      tests/r4/, tests/r6/  blind rounds, unedited
scripts/        planted-bug mutation check, MCP smoke test
reports/        committed benchmark outputs
docs/           demo video, cover image, and hackathon archive (docs/hackathon/)
bob_sessions/   full IBM Bob Hackathon 2026 case-study logs + screenshots
.bob/           example agent config (MCP, restricted Test Engineer mode, skill)
.github/        CI workflows, issue/PR templates
action.yml      reusable composite GitHub Action for testgen verify
```

---

## Origin

TestGenAI was originally built during the **IBM Bob Hackathon 2026**, where 11 recorded agent sessions (documented in [`bob_sessions/`](bob_sessions/) and [`docs/hackathon/`](docs/hackathon/)) drove the blind rounds, real bug fix, parallel mutant triage, and lie-detector audit. Since then it has evolved into an agent-agnostic open-source tool.

## License

[MIT](LICENSE)
