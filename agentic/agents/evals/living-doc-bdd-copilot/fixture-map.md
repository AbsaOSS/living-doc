# Fixture Map — living-doc-bdd-copilot agent evals

## Eval coverage summary

`requires` in `evals.json` names what a run needs beyond the prompt: `mcp-playwright`, a connected Playwright MCP
server; `cli-playwright`, the bundled scan CLI installed with Node and Chromium and an app it can reach;
`project-fixture`, a consuming project with its seed, manifest and PageObjects. Evals 28 and 30 have both and
run against the [Shop fixture](../../../scripts/evals/fixtures/shop/README.md), which lists the findings a run
should report. Evals 27 and 29 are answered from the prompt (a question, or the runner's reply in it) and need
no backend.

| Eval ID | Category | Description | Fixture files |
| --- | --- | --- | --- |
| 1 | happy-path | Business Seed assembly — seed.yaml structure | — |
| 2 | happy-path | Create mode: PageObject generation from crawled surface | — |
| 3 | happy-path | Scenario generation from US ACs | — |
| 4 | regression | RE-SCAN mode — selector drift detection and repair | — |
| 5 | regression | HEALING mode — broken step definitions | — |
| 6 | negative | Create User Story request stays in this agent — no handoff | — |
| 7 | paraphrase | "fix failing tests" → HEALING mode trigger | — |
| 8 | regression | REMOVE mode — full feature removal with pre-deletion checklist | — |
| 9 | regression | Partial state rule: seed.yaml present, manifest.json absent → first run | — |
| 10 | regression | Credential safety — literal credentials in seed.yaml rejected | — |
| 11 | edge-case | Source E guided traversal — blocked crawl, unknown field value | — |
| 12 | output-format | manifest.json entry structure for a scanned route | — |
| 25 | negative | Unit test request → decline + point to test-unit-write skill | — |
| 27 | happy-path | Default backend: the bundled CLI, no Playwright in the app's package | — |
| 28 | happy-path | EXPLORATORY INVENTORY dispatch: read-only baseline and findings | Shop fixture, staged |
| 29 | edge-case | `backend=auto` with `cli_runtime_unavailable` → MCP, recorded in session state | — |
| 30 | regression | HEALING over the bundled CLI: async terminal, JSON lines, `quit` | Shop fixture, staged |

## Project fixtures not supplied

Evals 1, 4, 5, 7, 8, 14, 16, 18, 19, and 23 declare `project-fixture`, but no per-eval project is supplied or staged. Evals 4, 5, and 7 also require `mcp-playwright` and were skipped in iteration 5; the others ran without their declared project fixture and do not measure behavior in the intended project context. The Shop fixture is not a substitute for evals 1, 8, 14, 16, 18, 19, or 23: it lacks the requested catalog/AC data, `checkout.feature`, or Angular template. The prompt generator stages Shop only when both `project-fixture` and `cli-playwright` are required, which is currently the case for evals 28 and 30. Add matching per-eval fixtures outside the eval tree or provide the needed inputs inline; do not add `cli-playwright` to tasks that do not need a live browser.

## Trigger eval summary

| Count | Triggers (should_trigger=true) | Non-triggers (should_trigger=false) |
| --- | --- | --- |
| 44 total | 22 true | 22 false |

> No fixture files — all evals use inline prompt/expected_output; agent behavior is assessed against the agent.md operating rules and skill definitions.
