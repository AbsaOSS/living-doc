# Fixture Map — living-doc-pageobject-scan

## Fixture files

Eval 18 runs against the staged [Shop fixture](../../../../scripts/evals/fixtures/shop/README.md) and needs the bundled CLI; eval 6 needs a live MCP Playwright server. Evals 12 and 19–24 are answered from the prompt; every other eval is conversational or has its inputs inline.

## Eval to fixture mapping

`requires` in `evals.json` names what a run needs beyond the prompt: `mcp-playwright`, a connected Playwright MCP
server; `cli-playwright`, the bundled CLI installed with Node and Chromium and an app it can reach;
`project-fixture`, a consuming project with its seed, manifest and PageObjects. Eval 18 has both and runs
against the [Shop fixture](../../../../scripts/evals/fixtures/shop/README.md), which lists the findings a run
should report. Evals 12 and 19–24 are answered from the prompt (a question, or the runner's replies in it) and
need no backend.

| Eval ID | Category | Fixture file(s) | Coverage |
| --- | --- | --- | --- |
| 1 | happy-path | _(none — URL-based Create mode)_ | Bootstrap CheckoutPage from /checkout: elements, selectors, Feature link |
| 2 | happy-path | _(none)_ | Fragile positional selector: FRAGILE comment + data-testid recommendation |
| 3 | happy-path | _(none)_ | Maintain mode: renamed data-testid selector → BREAKING CHANGE report |
| 4 | regression | _(none)_ | Maintain mode: removed element → BREAKING comment, never auto-delete method |
| 5 | negative | _(none)_ | Routing: BDD scenario generation → living-doc-scenario-creator |
| 6 | paraphrase | _(MCP required)_ | "Playwright tests failing after redesign" → Maintain mode |
| 7 | edge-case | _(none)_ | API endpoint: PageObjects are for UI only → living-doc-create-functionality |
| 8 | output-format | _(none)_ | Python CheckoutPage skeleton: ALL_CAPS constants, method stubs, living-doc header |
| 9 | happy-path | _(none)_ | Create mode Step 5: Functionality stubs from discovered behaviors |
| 10 | output-format | _(none)_ | TypeScript CheckoutPage: readonly Locators, async methods, living-doc header |
| 11 | edge-case | _(none)_ | Maintain mode: multi-step auth route — navigation_context string with sequential steps |
| 12 | happy-path | _(none)_ | Default backend: the bundled CLI, installed under the skill, config check before the session |
| 13 | negative | _(none)_ | Explicit `backend=mcp` unavailable: stop, no switch to the CLI |
| 14 | output-format | _(none)_ | manifest.json contract: object-shaped root, normalized `test_id`/`suggested_test_id` keys, string navigation_context |
| 15 | output-format | _(none)_ | Closeout validation gate: validate_artifacts.py on manifest (--canonicalize) and seed before reporting done |
| 16 | happy-path | _(none)_ | Header migration: `migrate_pageobject_headers.py` report, then `--fix` |
| 17 | edge | _(none)_ | Header migration: why `status: STUB` without `stub-reason:` needs a human |
| 18 | happy-path | _(Shop fixture, staged)_ | EXPLORATORY INVENTORY: read-only baseline, progress per route, ADDED / CHANGED / MISSING / NOT REACHED |
| 19 | happy-path | _(none)_ | CLI RE-SCAN: `goto` and `scan` JSON lines, BREAKING CHANGE, `scan_status`, `quit` |
| 20 | edge-case | _(none)_ | `backend=auto` with `cli_runtime_unavailable`: switch to MCP and say so |
| 21 | negative | _(none)_ | `backend=auto` after a failed CLI login: no switch to MCP |
| 22 | negative | _(none)_ | Explicit `backend=cli` without its runtime: install command, no switch to MCP |
| 23 | edge-case | _(none)_ | CLI login at an unapproved identity provider: confirm the origin, `--headed`, never bypass MFA |
| 24 | edge-case | _(none)_ | CLI login form not detected: `app.login_test_ids` in `seed.yaml` |

## Comparison caveat

Eval 18's Shop project is staged for both arms, but the baseline commit predates the bundled CLI. The `with_skill` arm can use the CLI while `old_skill` must use MCP or stop, so their scores are not a fair comparison of skill quality. Use the same backend for both arms when available; otherwise treat eval 18 as non-discriminating.

## Trigger eval summary

31 entries: 16 `should_trigger=true`, 15 `should_trigger=false`

| Routes to | Query count |
| --- | --- |
| living-doc-create-user-story | 1 |
| living-doc-scenario-creator | 1 |
| living-doc-update | 1 |
| living-doc-create-functionality | 1 (API endpoint redirect) |
