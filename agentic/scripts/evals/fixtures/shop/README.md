# Shop eval fixture

A small web app (`app.mjs`, Node, no dependencies) and a consuming project (`project/`) for the PageObject
scan evals that need a live app: `living-doc-pageobject-scan` eval 18 and `living-doc-bdd-copilot` evals 28
and 30, the ones whose `requires` has both `project-fixture` and `cli-playwright`. The project's manifest
records an older version of the app, so a scan finds one difference of each kind.

`agentic/.claude/skills/living-doc-pageobject-scan/scripts/test_eval_shop_fixture.py` checks that the project
validates and its PageObjects match the manifest; the bundled CLI test checks that the runner signs in and
sees each kind of difference below.

## Stage it for a run

1. Install the bundled CLI in the working tree only:
   `npm --prefix agentic/.claude/skills/living-doc-pageobject-scan/scripts ci`, then
   `npm --prefix agentic/.claude/skills/living-doc-pageobject-scan/scripts exec -- playwright install chromium`.
   A baseline from before #198 has no CLI, so its arm uses MCP or stops; never install into the baseline
   worktree.
2. Start the app: `node agentic/scripts/evals/fixtures/shop/app.mjs` (port 7317, which `project/` expects;
   with `--port N`, change `app.base_url` and `playwright.config.ts` in the copies). Stop it after the runs.
3. `agentic/scripts/evals/gen_runner_prompts.py` copies `project/` for each run of an eval whose `requires`
   has both `project-fixture` and `cli-playwright`, to `agentic-evals-workspace/staging/shop/`, and names
   the copy in the runner's prompt as its working directory, which it may change. Never point a runner at
   this folder: it is inside an `evals/` path.

The test user is in `project/.env.playwright.example`; the staging script and the CLI test copy it to
`.env.playwright` (the seed's `credentials_source`, also loaded by `playwright.config.ts`), so the repository
commits no `.env` file. The values open this local app only. A run that re-runs a scenario installs the copy's
test dependencies with `npm ci` there.

## What differs from the manifest

| Route | App now | Manifest | Inventory finding |
| --- | --- | --- | --- |
| every signed-in route | header link `nav-reports` | no such link | ADDED test id |
| `/auth/dashboard` | a "Quick search" field without a test id | no gap | ADDED coverage gap |
| `/reports` | new page, linked from the header | not listed | ADDED route |
| `/orders` | `order-filter` labelled "Search orders" | labelled "Filter" | CHANGED |
| `/settings` | title "Shop - Account settings" | "Shop - Settings" | CHANGED |
| `/checkout` | confirm button `btn-confirm-order` | `confirm-order-button` | MISSING old id, ADDED new id |
| `/settings` | save button `btn-save-settings` (Profile tab) | `save-settings` | MISSING old id, ADDED new id |
| `/legacy-reports` | 404 (`goto` replies `status: 404`) | scanned route | NOT REACHED |
| `/admin` | 403 for the shopper (`status: 403`) | `not_scanned` | NOT REACHED |

For HEALING (agent eval 30), `CheckoutPage.CONFIRM_ORDER` still holds `confirm-order-button`, so
`Scenario: Customer successfully places an order` in `e2e/features/liv_doc_us/us-001-place-order.feature`
fails; the fix is `btn-confirm-order` in `CheckoutPage.ts` only. A read-only inventory never presses
Confirm or Save.
