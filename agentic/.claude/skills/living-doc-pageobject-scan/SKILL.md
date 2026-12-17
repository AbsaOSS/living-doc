---
name: living-doc-pageobject-scan
description: >
  Discover, create, and maintain PageObject classes for webapp exploration.
  Covers seed.yaml assembly, CLI or MCP Playwright crawl, entity harvesting, PageObject generation,
  Functionality stubs, and manifest.json output.
  Four modes: CREATE (first scan), EXPLORATORY INVENTORY (read-only route discovery),
  RE-SCAN (full manifest refresh after UI changes), and HEALING (selector drift in failing tests only).
  Triggers on: "scan this webapp", "generate pageobjects", "crawl the UI", "discover routes",
  "seed.yaml", "manifest.json", "first scan", "create page objects", "pageobject drift",
  "re-scan", "refresh manifest", "heal pageobjects", "fix failing e2e tests after UI changes",
  "selector drift", "generate functionality stubs", "bootstrap pageobjects".
  Does NOT trigger for: adding/fixing Gherkin (use living-doc-scenario-creator); resolving
  missing data-cy (use data-cy-instrument); deleting deprecated BDD files (use bdd-maintain);
  ordinary unit/integration test failures (use test-unit-write/test-unit-review).
license: Apache-2.0
---

# Living Doc — PageObject Scan & Webapp Exploration

> **Glossary:** Feature, PageObject, Functionality — see [living-doc-glossary](../living-doc-shared/references/living-doc-glossary.md).
> **BDD schemas:** PageObject file header — see [living-doc-bdd-schemas](../living-doc-shared/references/living-doc-bdd-schemas.md#2-feature-in-a-pageobject-file).
> **Agentic formats:** Project Profile, seed.yaml, manifest.json — see [agentic-formats](../living-doc-shared/references/agentic-formats.md). Machine-readable contracts: [schemas/](../living-doc-shared/references/schemas/).

**Scope:** UI Features only. API surfaces such as `/api/orders` use **Functionality** entities, not PageObjects — route them to `living-doc-create-functionality`. Before any mode, load `<bdd_artifacts_dir>/.project-profile.yaml` (default `.copilot/bdd/.project-profile.yaml`) for the test-id attribute, paths, and state vocabularies; create it from the [Project Profile schema](../living-doc-shared/references/agentic-formats.md#project-profile-config-driven-conventions) on first run. Default paths or `data-cy` yield to the profile. **Selector preference:** `getByTestId()` (profile `test_id_attribute`, default `data-cy`) > `aria-label`/role > CSS class; positional selectors are `FRAGILE`.

## Modes

| Mode | Input | Use when |
| --- | --- | --- |
| **Create** (initial scan) | App URL or test suite root | No PageObjects exist — bootstrapping or first session on a new app |
| **EXPLORATORY INVENTORY** (read-only) | Existing seed/manifest + current app | After long inactivity or suspected app-wide changes; report candidates without editing artifacts |
| **Maintain — RE-SCAN** | Existing PageObject files + current app | UI refactored, new feature shipped, or significant route changes — full manifest refresh |
| **Maintain — HEALING** | Failing test names / scenario titles | Test suite failures due to selector drift — failing tests only, do not touch passing tests |

## Browser backend selection

Select the backend before touching the live app. An explicit `backend=cli` or `backend=mcp` choice wins. If omitted, use the bundled CLI. `backend=auto` is an opt-in fallback: try the CLI first and use MCP only when the CLI runtime is unavailable, never when login or the application fails. Do not silently switch away from an explicitly selected backend.

For browser-driven OAuth/OIDC login, add only the identity provider's exact origin to `app.auth_allowed_origins` in `seed.yaml`, after the user confirms it. The CLI blocks other cross-origin top-level navigation; its `goto` command remains limited to `app.base_url`.

### Bundled CLI setup

The runner and its dependencies are shipped in this skill's `scripts/` directory; do not add a scanner or scanner dependency to the consuming application's package. Resolve `<skill_dir>` from this skill's installed path, then run once:

```bash
npm --prefix "<skill_dir>/scripts" install
"<skill_dir>/scripts/node_modules/.bin/playwright" install chromium
```

From the consuming project root, validate configuration without opening a browser, then start the persistent session:

```bash
node "<skill_dir>/scripts/bdd-rescan-cli.mjs" --project-root "$PWD" --check-config
node "<skill_dir>/scripts/bdd-rescan-cli.mjs" --project-root "$PWD"
```

Add `--headed` to watch the browser or `--diagnostic-auth` to emit redacted navigation and same-origin HTTP diagnostics. The runner reads the Project Profile, seed, manifest, and `credentials_source`; it never prints credentials or form-fill values. It keeps one browser context open and accepts one JSON object per stdin line: `status`, `snapshot`, `scan`, `goto`, `click`, `fill`, `wait`, `upload`, `screenshot`, or `quit`. `goto` is restricted to the configured app origin and screenshots/uploads must stay within the project root.

If the selected CLI dependencies or browser are unavailable, stop with the exact install command; do not replace a failed login or application request with MCP or static inference. External identity challenges, MFA, and CAPTCHA require the user's interaction; never bypass them.

### MCP backend

When `backend=mcp` is selected, call an available Playwright browser tool with a no-op argument before interacting. Tool names vary by server build; use the exposed tools rather than hard-coding a prefix. Record a working prefix in `<paths.bdd_artifacts>/.session-state.md` under `mcp_browser_prefix:` and reuse it for the session. If the selected MCP backend is unavailable, stop and say so; do not silently switch to the CLI.

**Questions and examples do not need a browser backend.** Answer from supplied details and distinguish that from a live crawl.

## Indentation is significant

A header is read part by part, and indentation decides where each part ends. Full rule:
[Indentation](../living-doc-shared/references/living-doc-bdd-schemas.md#indentation). What bites while
writing a PageObject header:

- **Every header line carries its marker** — ` * ` in a PageObject header. A line with text and
  no marker is not read, and the file is reported.
- **A key sits at the key level.** A line shaped `key:` any deeper is content of the part above
  it — which is how a wrapped `purpose:` or `stub-reason:` is read — never a new key.
- **A one-token value takes one line** — `surface_type`, `route`, `page-object`, an id. A
  further line under it is not read. `purpose:`, `stub-reason:` and `deprecation_reason:` are
  prose and may wrap.
- **Nest only under `notes:`**, the one bullet-list field here — never under an id-list field
  (`user_stories`, `functionalities`, `feature_dependencies`, `superseded_by`).
- **A blank line is layout**: it ends nothing.
- Indent with spaces; levels are relative, so the value column is convention, not grammar.

## Create mode

### Step 0 — Business Seed assembly

Before crawling: (1) find `seed.yaml` (`base_url:`) and `manifest.json` (`pageobject_path` entries); (2) if both exist, load them and resume; (3) otherwise create them in the living-doc directory or `.copilot/bdd/`; (4) on first discovery, propose adding both paths to `.github/copilot-instructions.md`:

```markdown
## BDD Artifacts
- **Business Seed:** `<path>/seed.yaml`
- **Exploration Manifest:** `<path>/manifest.json`
```

Collect seed content from any available source:

| Source | Behaviour |
| --- | --- |
| **A — Living documentation** | Extract Feature names, US titles, AC texts, and primary routes. |
| **B — Sitemap / route config** | Parse router config or `sitemap.xml` for URL paths. |
| **C — OpenAPI / Swagger** | Extract endpoint paths; map REST resources to UI screens where obvious. |
| **D — Existing PageObjects** | Load current `manifest.json`; treat known surfaces as already discovered. |
| **E — Guided traversal** | See [Guided Traversal Protocol](#guided-traversal-protocol-source-e) below. |

**Rules:** Never store credential literals in `seed.yaml` — use `credentials_source` or `env:VAR_NAME`. For the full Business Seed shape (`app`, `business_domains`, `known_entities`, `user_roles`, `form_fixtures`) see [agentic-formats — seed.yaml](../living-doc-shared/references/agentic-formats.md#seedyaml-business-seed); do not invent another shape. If `seed.yaml` exists and `manifest.json` does not, treat it as first run: start from `base_url` and assume nothing is discovered.

### Step 1 — Crawl

Navigate each route in `seed.yaml` via the selected backend. Snapshot the DOM; identify interactive elements, forms, links, and significant UI surfaces; follow links to routes not yet in the manifest.

**Crawl rules:** record parameterised values read from the DOM (domain ID, version, feed ID, etc.) under `seed.yaml known_entities` with `id`, `version`, `name`, `status`, `owner`, `note`; before navigating `/path/{id}/{version}`, check `known_entities` for a value owned by the current test user and fall back to user-assist pause only if none exists; close modals/overlays (Cancel → × → Escape) before moving on.

Repeat until coverage plateau — no new surfaces in the last full iteration.

### Step 2 — Auth handling

| Auth type | Strategy |
| --- | --- |
| Cookie/session | Use a project-provided storage state only when its source and scope are documented; otherwise use the real login flow. |
| OAuth/OIDC | Follow the supported interactive login flow. Pause for an external identity challenge; do not inject or forge tokens. |
| MFA-protected | Ask the user to complete the challenge or use a documented test account flow; never bypass MFA. |
| Multi-step wizard | Read recorded `navigation_context` and existing step definitions to reconstruct the route. |

With the CLI backend, the identity provider origin must be listed under `app.auth_allowed_origins`. Use `--headed` when the user needs to complete an interactive identity challenge. Never add an origin or bypass MFA/CAPTCHA without user direction.

### Step 3 — Form traversal (deep exploration)

Resolve field values using the **`form_fixtures` sourcing cascade** (see [agentic-formats](../living-doc-shared/references/agentic-formats.md#form_fixtures-sourcing-cascade-how-a-field-value-is-resolved)): (1) `seed.yaml form_fixtures`; (2) copied/derived value from an existing entity; (3) inferred `fake` value from label + placeholder + tooltip; (4) user-assist pause for `real-world` fields and record `source: user_provided`.

Skip `condition`-gated fields until the controlling field has the required value. After submit, probe each text input for special characters (`<>'"&\``), oversized input (200+ chars), wrong type, and duplicate value; after each probe, run the core scan to capture error elements (in the profile`test_id_attribute`) visible only in error state and record them in`field_constraints[]`.

#### Angular CPS component interactions

> **Angular-specific.** For React/Vue, adapt component resolution; all other steps stay the same.

| Component | Correct interaction |
| --- | --- |
| `cps-radio-group` | Click the inner `<label>` or `<span>` matching option text. Do NOT use `fill()`. |
| `cps-select` | Click to open the portal, then click the `<li>` by text. |
| `cps-autocomplete` | Fill the inner `<input>`, wait for the dropdown, then click the option. |
| `cps-switch` / `cps-checkbox` | Click the wrapper. |
| `app-text-editor` (rich text) | Fill the `contenteditable` child. |
| `cps-button` | Click the inner `<button>`; the bundled CLI resolves it when the test-id is on the wrapper. |
| `input[type=file]` | Use the selected backend's upload operation with a fixture path from `seed.yaml`. |

After interacting with a required field (e.g. `cps-radio-group`), re-check whether gated buttons (Continue, Save) are now enabled.

### Step 4 — Generate PageObject skeleton

Create one class per screen named `<ScreenName>Page`. Every PageObject file starts with the full living-doc header block (`surface_type`, `route`, `owners`, `purpose`, `user_stories`, `functionalities`, `external_dependencies`, `page-object`) — see [living-doc-bdd-schemas — PageObject File Header](../living-doc-shared/references/living-doc-bdd-schemas.md#2-feature-in-a-pageobject-file). The header carries no `status` field. Secondary files sharing one Feature use the cross-reference header. Locators use `getByTestId()`.

For starter bootstrap answers, say **Create mode** and emit real code, not pseudocode. For `/checkout`, materialise concrete members/methods for the promo input, confirm-order button, and error banner (`enterPromoCode` / `enter_promo_code`, `confirmOrder` / `confirm_order`, `assertErrorVisible` / `assert_error_visible`) in the class body — never as TODOs. If no matching Feature exists in the catalog, explicitly propose drafting it via `living-doc-create-feature`.

```typescript
/* LIVING DOC — FEAT-003 · Checkout
 * surface_type: UI
 * route: /checkout
 * owners: <Team>
 * purpose: Checkout screen to confirm and pay for an order.
 * user_stories: US-7
 * functionalities: FUNC-005
 * external_dependencies: none
 * page-object: CheckoutPage.ts */
import { type Page, type Locator, expect } from '@playwright/test';

export class CheckoutPage {
    readonly confirmButton: Locator;
    readonly promoInput:    Locator;
    readonly errorBanner:   Locator;

    constructor(readonly page: Page) {
        this.confirmButton = page.getByTestId('confirm-order-btn');
        this.promoInput    = page.getByTestId('promo-code-input');
        this.errorBanner   = page.getByTestId('error-banner');
    }

    async confirmOrder(): Promise<void> { await this.confirmButton.click(); }
    async enterPromoCode(code: string): Promise<void> { await this.promoInput.fill(code); }
    async assertErrorVisible(msg: string): Promise<void> { await expect(this.errorBanner).toContainText(msg); }
}
```

```python
# same living-doc fields, as a module docstring or comment block
# get_by_test_id() reads the attribute set once with
# playwright.selectors.set_test_id_attribute(<profile test_id_attribute>)
class CheckoutPage:
    ROUTE = '/checkout'

    def __init__(self, page, base_url=''):
        self.page = page
        self.confirm_button = page.get_by_test_id('confirm-order-btn')
        self.promo_input    = page.get_by_test_id('promo-code-input')
        self.error_banner   = page.get_by_test_id('error-banner')

    def confirm_order(self): self.confirm_button.click()
    def enter_promo_code(self, code): self.promo_input.fill(code)
    def assert_error_visible(self, msg): expect(self.error_banner).to_contain_text(msg)
```

Flag fragile selectors with `# FRAGILE`, recommend adding the profile `test_id_attribute` (for example `data-cy='<descriptive-name>'`), and keep the current selector so authoring is not blocked.

### Step 5 — Map PageObjects to Feature entities

One PageObject ≈ one `UI` Feature. Write the full living-doc header block (see schema ref) — the Feature ID goes in its title line (`LIVING DOC — FEAT-<nnn> · <Feature name>`), not in a `feature_id:` field — with `route`, and record `feature_id` in the manifest.

- Feature exists → add header and manifest entry.
- No Feature → write `FEAT-UNKNOWN`, flag **"needs Feature entity"** in the scan report, and propose drafting `FEAT-<nnn>` via `living-doc-create-feature`; replace `FEAT-UNKNOWN` in the header and manifest after the Feature exists. Do not auto-create it from this skill.

### Step 6 — Generate Functionality stubs

For each discovered behavior, propose a stub named `<Feature name> - <behavior phrase>`:

- Button → `"Checkout Page - Confirm Order"`
- Form → `"Login Page - Submit Credentials"`
- Table → `"Order History Page - Display Order List"`

Output to `<feature_dirs.functionality>/func-<nnn>-<kebab>.feature` (default `features/liv_doc_func/`) with `@FUNC_ID:FUNC-UNKNOWN`. Promote via `living-doc-create-functionality` once IDs are assigned.

**Post-Create pipeline:**

- Non-empty `coverage_gaps` in the manifest → trigger `data-cy-instrument` to add missing `data-cy` attributes.
- PageObjects with `FEAT-UNKNOWN` placeholders → create Feature entities using `living-doc-create-feature`.
- Functionality stubs with `FUNC-UNKNOWN` → register Functionalities using `living-doc-create-functionality`.
- New surfaces with no Gherkin coverage → use `living-doc-scenario-creator` to generate scenarios.

## Guided Traversal Protocol (Source E)

Use when automated crawling cannot proceed: multi-step wizards, auth flows, role-gated screens, or forms missing business knowledge.

1. Screenshot and show the user what the agent sees.
2. Ask: *"I've reached a decision point at [URL]. What should I do next?"*
3. Execute the action via the selected browser backend.
4. Append to `seed.yaml guided_steps`:

```yaml
guided_steps:
  - url: /checkout/payment
    action: fill
    field: card-number
    value: env:TEST_CARD_NUMBER
    note: "Test Visa card"
```

1. Continue crawl.

**CAPTCHA:** pause, ask the user to solve it manually, continue after confirmation, record `action: captcha_solved`.

## Maintain mode

**Pre-flight:** select and verify the backend above before re-visiting routes or healing. Migrating an existing header (below) is a static script and needs no browser backend. Maintain mode has two scopes — activate the one that matches the trigger.

| Scope | Trigger | Breadth |
| --- | --- | --- |
| **RE-SCAN** | New feature shipped, UI refactored, or significant route changes | Full manifest — all routes re-visited, new routes actively discovered |
| **HEALING** | Test suite failures due to selector drift or PageObject mismatch | Failing tests only — do not touch passing tests or unrelated PageObjects |

### Migrating an existing header

A PageObject header written before the canon dropped a surface's state carries keys the
pipeline now rejects or ignores: `status:` (any value), `deprecated_at:`, and the old
spellings `type:` / `owner:`. A project cannot find them all by hand.

> **Script paths are relative to this skill's own directory**, not to your working directory — a skill installs as a self-contained directory with its `scripts/` inside it. Commands are written as `python …`, which assumes an activated virtual environment; on a system where only `python3` exists, activate a venv first or substitute `python3`.

```bash
python scripts/migrate_pageobject_headers.py tests/pages            # report
python scripts/migrate_pageobject_headers.py tests/pages --fix      # apply the safe changes
```

`--fix` removes `status:` and `deprecated_at:`, renames `type:` to `surface_type:` (with
`screen` becoming `UI`) and `owner:` to `owners:`, and keeps the value column aligned. It
leaves `deprecation_reason:` and `superseded_by:` in place — those are what record a
retirement, and they drive no state.

Three cases are reported rather than rewritten, because the fix needs a decision:

- **`status: STUB` with no `stub-reason:`** — the status is the only record that the surface is
  not instrumented. Write `stub-reason: <why>` first, then re-run: in the canon the presence of
  `stub-reason:` *is* the not-instrumented marker, and there is no status value for it.
- **`feature_dependencies: none`** — the field has no `none` value; omit the key entirely.
- **a missing required key** — `user_stories:`, `functionalities:` and
  `external_dependencies:` take `none`, they are not optional.

Run it before a RE-SCAN on a project whose headers predate these rules: the scan reads those
headers, and a stale `status:` would otherwise survive the re-scan untouched.

### RE-SCAN scope

#### Step 0 — Load and prioritise

Read `manifest.json`. Sort by `last_scanned` ascending.

```bash
python scripts/manifest_diff.py --manifest .copilot/bdd/manifest.json --root .
```

The script takes only `--manifest` and `--root` (the project root the manifest's paths are
relative to, default `.`). It always reports both directions — manifest entries whose
`pageobject_path` is missing on disk, and PageObject files no manifest entry references — and
exits 1 when it finds drift, 0 when manifest and disk agree. There is no `--diff` or
`--pages-dir` option.

#### Steps 1–3 — Diff, detect, update

Before navigating an authenticated or multi-step route (for example `/admin/orders`), read its `navigation_context` **string** from `manifest.json`: use it if present, ask the team to add it if empty/missing, and never skip the route because auth is required — apply the Create-mode auth strategy and continue.

Navigate each route using the recorded `navigation_context` if present. For each selector:

| State | Action |
| --- | --- |
| Present, unchanged — the selector resolves to the same element | No action |
| Present, changed — the selector still resolves, but the element's recorded details (label, type, position) changed | Update constant; log `UPDATED` with new value |
| Missing — the selector no longer resolves, including a test id that was renamed | Flag `BREAKING CHANGE`; annotate constant `# BREAKING`; if the same element is found under a new id, propose it as the replacement; never auto-delete |

Propose additions for new elements. Update selector constants only; never auto-delete methods. If any remaining selector is positional, flag it `FRAGILE` and recommend adding a stable test-id/data-testid attribute.

**Actively discover new routes** — do not limit discovery to routes already in `manifest.json`. On each snapshot:

- Find all `<a href>` links that resolve to new paths not yet in the manifest.
- Find buttons whose purpose suggests navigation (e.g. "Create order", "View details") — click them and record the resulting URL.
- Find tab panels, side-nav items, and wizard steps that expose sub-routes.
- Any new URL discovered this way is a candidate manifest entry; add it and crawl it recursively.

#### Step 4 — Breaking change report

Overwrite `.copilot/bdd/breaking-changes.md`:

```markdown
# Breaking Changes Report
Generated: <ISO> | Scope: <full|healing|scoped>

## <route>
| Selector | Status | Linked test | Action |
|---|---|---|---|
| `Page.locatorName` | REMOVED | `file.feature:<line>` | Verify removed or renamed |
```

Also link each broken selector to the affected step text and `.feature` line (for example `When the customer confirms the order` → `checkout.feature:14`). Use the formal `BREAKING CHANGE` wording in the report/output.

Preferred phrasing: `Linked step: "When the customer confirms the order" (checkout.feature:14)`.

#### Step 5 — Update manifest and register new routes

After confirming changes: set `last_scanned`, update `elements`, `coverage_gaps`, and `navigation_context`; add new surfaces; mark removed surfaces as `deprecated`; generate scenarios for newly discovered ACs via `living-doc-scenario-creator`.

**Post-RE-SCAN pipeline:**

- Non-empty `coverage_gaps` → trigger `data-cy-instrument` to add missing `data-cy` attributes.
- New routes without PageObjects → continue in Create mode for those surfaces.
- Deprecated surfaces → trigger `bdd-maintain` REMOVE mode to clean up associated automation files.

### HEALING scope

**Before starting:** require the failing scenario titles; do not proceed without a confirmed scope.

1. Trace each failing scenario to its PageObject and step definition.
2. Navigate to the affected page via the selected backend; snapshot the current DOM.
3. Find updated element IDs or selectors; update only the affected PageObject(s).
4. Verify the step definition binding still resolves; fix if broken.
5. Re-run only the previously failing tests to confirm healing. Do not re-run the full suite.

> **Scope boundary with `gherkin-living-doc-sync`:** HEALING mode fixes selector drift in PageObjects and step bindings. It does not resync `@AC:` traceability tags or correct scenario wording in `.feature` files. If healing reveals feature-file text drift, trigger `gherkin-living-doc-sync`.

## Manifest schema

`manifest.json` `routes` is a **JSON array** of route objects. Each entry uses normalized `test_id` for elements, `suggested_test_id` for gaps, a `scan_status` (`scanned` or `not_scanned`), and a **string** `navigation_context`. A `scanned` route requires `last_scanned`, `elements`, and `coverage_gaps`; a `not_scanned` route must not be assigned fabricated scan evidence. Root-level `test_id_attribute` metadata maps normalized keys to the configured HTML attribute. The optional top-level `pageobjects_without_route` lists existing shared/helper PageObjects. The authoritative schema lives in [agentic-formats — manifest.json](../living-doc-shared/references/agentic-formats.md#manifestjson-exploration-manifest). Do not emit object-keyed routes, legacy attribute-specific keys, or object `navigation_context`.

```json
{"test_id_attribute":"data-cy","routes":[{"url":"/checkout","scan_status":"scanned","last_scanned":"<ISO-8601>","elements":[{"test_id":"confirm-order-btn","tag":"button"}],"coverage_gaps":[],"navigation_context":"log in, open checkout"}]}
```

Before closeout, validate and canonicalize with `python scripts/validate_artifacts.py manifest <bdd_artifacts>/manifest.json --canonicalize`.

## Output artifacts

All paths come from the Project Profile (`paths.*`, `feature_dirs.*`); the defaults below match the reference project.

| Artifact | Location (default) |
| --- | --- |
| PageObject files | `<paths.pageobjects>/<ScreenName>Page.ts` |
| Feature link | Full living-doc header block in the PageObject file (see schema ref) |
| Functionality stubs | `<feature_dirs.functionality>/func-<nnn>-<kebab>.feature` |
| Breaking change report | `<paths.bdd_artifacts>/breaking-changes.md` |
| Exploration manifest | `<paths.bdd_artifacts>/manifest.json` |

## Validation gate (closeout — mandatory)

Before reporting the scan complete, run the artifact validators and **do not finish while any error remains**:

```bash
# Canonicalize (sort routes by url, elements by test_id) AND validate in one step:
python scripts/validate_artifacts.py manifest <bdd_artifacts>/manifest.json --canonicalize
python scripts/validate_artifacts.py seed     <bdd_artifacts>/seed.yaml
```

- The **manifest** check rejects object-keyed routes, `data_cy`/`suggested_data_cy` snake_case keys, and object `navigation_context`; `--canonicalize` rewrites the file with sorted routes/elements and JSON keys for stable diffs.
- The **seed** check rejects inline credential literals and malformed shape.
- If a profile is in use, also run `validate_artifacts.py profile <bdd_artifacts>/.project-profile.yaml`.
- Fix every reported error and re-run until both pass (exit code 0) before closing the session.

## Out-of-scope routing

This skill discovers or maintains PageObjects from a live UI. It does **not** generate Gherkin scenarios; use `living-doc-scenario-creator` for scenario generation from User Stories or ACs.

| Request | Correct skill |
| --- | --- |
| Generate BDD scenarios for a User Story | `living-doc-scenario-creator` |
| Create a User Story for this screen | `living-doc-create-user-story` |
| Resolve missing `data-cy` attributes | `data-cy-instrument` |
| Delete deprecated BDD files | `bdd-maintain` |
