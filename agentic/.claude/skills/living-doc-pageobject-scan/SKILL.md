---
name: living-doc-pageobject-scan
description: >
  Discover, create, and maintain PageObject classes for webapp exploration.
  Covers seed.yaml assembly, CLI or MCP Playwright crawl, PageObject generation,
  Functionality stubs, and manifest.json output.
  Four modes: CREATE (first scan), EXPLORATORY INVENTORY (read-only route discovery),
  RE-SCAN (full manifest refresh after UI changes), and HEALING (selector drift in failing tests only).
  Triggers on: "scan this webapp", "generate pageobjects", "crawl the UI", "discover routes",
  "read-only route inventory",
  "seed.yaml", "manifest.json", "first scan", "create page objects", "pageobject drift",
  "re-scan", "refresh manifest", "heal pageobjects", "fix failing e2e tests after UI changes",
  "selector drift", "generate functionality stubs", "bootstrap pageobjects".
  Does NOT trigger for: adding/fixing Gherkin (use living-doc-scenario-creator); resolving
  missing data-cy (use data-cy-instrument); deleting deprecated BDD files (use bdd-maintain);
  ordinary unit/integration test failures (use test-unit-write/test-unit-review).
license: Apache-2.0
---

# Living Doc — PageObject Scan & Webapp Exploration

> **Constitution:** rules every generated artifact must follow — see [living-doc-constitution](../living-doc-shared/references/living-doc-constitution.md).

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

Select the backend before touching the live app. An explicit `backend=cli` or `backend=mcp` choice wins. If omitted, use the bundled CLI. `backend=auto` is an opt-in fallback: try the CLI first and use MCP only when the CLI runtime is unavailable (Node is missing, or the runner replies `fatal` with `code: cli_runtime_unavailable`), never when login or the application fails. Do not silently switch away from an explicitly selected backend.

For browser-driven OAuth/OIDC login, add only the identity provider's exact origin to `app.auth_allowed_origins` in `seed.yaml`, after the user confirms it. The CLI blocks other cross-origin top-level navigation; its `goto` command remains limited to `app.base_url`.

### Bundled CLI setup

The runner, its lockfile and a `.gitignore` for its `node_modules/` ship in this skill's `scripts/` directory; do not add a scanner or scanner dependency to the consuming application's package. Resolve `<skill_dir>` from this skill's installed path, then run these after installing the skill, and again after a kit update that changes `scripts/package-lock.json` (the release notes say so):

```bash
npm --prefix "<skill_dir>/scripts" ci
npm --prefix "<skill_dir>/scripts" exec -- playwright install chromium
```

From the consuming project root, validate the configuration without opening a browser, then start the persistent session:

```bash
node "<skill_dir>/scripts/bdd-rescan-cli.mjs" --project-root "$PWD" --check-config
node "<skill_dir>/scripts/bdd-rescan-cli.mjs" --project-root "$PWD"
```

`--check-config` prints `login_controls`: `seed` when `app.login_test_ids` is set, `detected-at-runtime` when the runner finds the login form itself. Report it to the user after the check. The check rejects an `app.base_url`, `app.auth_entry_path`, `app.login_path` or `app.auth_allowed_origins` entry that carries credentials (`https://user:password@host`), and never prints the rejected value. It prints `app.base_url` and `app.auth_entry_path` without their query.

When the BDD artifacts are not in `.copilot/bdd`, add `--artifacts <paths.bdd_artifacts>` to both commands: the profile, seed and manifest are read there. `--profile`, `--seed` and `--manifest` set single paths; `--username-var` and `--password-var` name the credential variables.

The runner reads the Project Profile, `seed.yaml`, `manifest.json` when it exists (a first scan has none), and `credentials_source`; it never prints credentials or form-fill values in free text, while test ids and paths keep their values. It keeps one browser context open and accepts one JSON object per stdin line using the `op` key: `status`, `snapshot`, `scan`, `goto`, `click`, `fill`, `wait`, `upload`, `screenshot`, or `quit`. For example, send `{"op":"scan"}` or `{"op":"goto","path":"/orders"}`; close the session with `{"op":"quit"}`. `--headed` shows the browser, `--diagnostic-auth` emits redacted navigation and same-origin HTTP diagnostics, and `--auth-timeout SECONDS` sets how long it waits for a login (default 45 s after submitting a form, 300 s for a sign-in the user completes). The paths it reports keep a client-side router's hash route (`/#/orders`) and drop the query and any other fragment.

- **Scan.** `scan` lists the visible test-id elements and the interactive elements without one as coverage gaps: native controls, ARIA widgets, and custom controls that take focus (`tabindex`) or text (`contenteditable`), open shadow roots included. An element or gap on an ARIA tab panel carries the tab's name in `tab`; click the other tabs and scan again to cover their panels. The reply also lists same-origin `links` (`text`, `path`); use them to find routes to `goto` next.
- **Repeated test ids.** `click`, `fill` and `wait` act on the first visible element with the test id; when more carry it, the reply says how many in `matches`.

- **Login.** The runner opens `app.login_path` (default `app.auth_entry_path`, from which the app redirects to its login) and fills the credentials into the app's own login form: the controls in `app.login_test_ids`, or else the form it detects by its password field (on a page that also offers single sign-on, the submit button after the password field). The login is confirmed when the browser settles on `app.auth_entry_path` with the network idle, the page is not an HTTP error (status 400 or higher, reported as a `fatal` that names the status, unless a marker from `app.auth_marker_test_ids` is visible, for a host that serves the app with such a status) and, if `app.auth_marker_test_ids` is set, one of those is visible. When detection fails, set `app.login_test_ids`; when the login page is elsewhere, set `app.login_path`. Copy user-supplied test-id values for these controls verbatim; do not rename, normalize, or infer them. A `login_test_ids` value equal to a credential is refused.
- **Identity provider.** The runner never fills credentials on another origin. When the login continues at an origin in `app.auth_allowed_origins`, it stops unless run with `--headed`; headed, it replies `auth_interaction_required` and waits for the user to finish the sign-in.
- **Navigation.** Top-level navigation, popups included, stays on `app.base_url` and `app.auth_allowed_origins`. A blocked navigation shows as `blocked_navigation` on the command's reply, and the page stays where it was. `goto` only accepts the app origin and replies with the page's HTTP `status`. An error shows every address without its query or fragment (a hash route such as `/#/orders` stays), so a token in `app.login_path` is never printed. Other navigations use the browser's own network; when a server redirect takes one to another origin, the runner clears the page that went there (a popup is closed) and replies with an error.
  - **Forms and redirects.** The runner sends a submitted form itself, redirect by redirect, so a 307 or 308 never re-sends it, credentials included, to another origin: a hop to an origin that is not allowed is blocked, and a hop to another allowed origin (an identity provider in `app.auth_allowed_origins`) is refused with an error that says the server may have accepted the form, before anything is sent. Hops within the form's own origin work, and a 301, 302 or 303 carries no body, so it may lead to an allowed origin. Where the sign-in needs a refused hop, use `backend=mcp`.
  - **Uploads.** After the login, a form with a file upload goes on the browser's network, which sends the file. The runner stops an upload form's 307 or 308 to another origin in the browser, before the hop is followed, with the same error; a login form that posts into an iframe gets the same check. An upload form that opens in a new window (a `target` attribute, `window.open`) is not sent after the login, because the runner cannot watch that window: it replies with an error, and the form goes out in the same tab or with `backend=mcp`.
  - **A form the runner cannot send** (Node does not trust a company CA, or the connection dies) is never handed to the browser, which would send it again without the hop check: the runner stops with `cli_runtime_unavailable`, or replies with an error after the login, and says that the server may have received the form once, so check before sending it again. With a company CA, set `NODE_EXTRA_CA_CERTS` to its certificate file, or use `NODE_OPTIONS=--use-system-ca` on Node 22.15 or newer, and start the runner again; where the sign-in needs the browser's own proxy or integrated sign-on, use `backend=mcp`.
  - **A form answered at another address.** A form that a 307 or 308 redirect leads to a page, not to another redirect, cannot be shown at the address it was sent to: the runner cancels that navigation and replies with an error (a `fatal` during the login) that names both addresses and says the server may have accepted the form.
  - **Not covered.** A login that a single-page app posts with `fetch` or XHR: those requests use the browser's network and are not checked for a redirect to another origin, so use a dedicated test account there.
- **Credentials.** Give the runner a dedicated test account, never a personal or production one.
- **Files.** `screenshot` writes `.png` or `.jpg` files under `<bdd_artifacts>/screenshots/` and refuses a path that goes through a link at or below that folder; `upload` takes one file (not a folder) from `<bdd_artifacts>/fixtures/`, after resolving links, and refuses `.env` files and the `credentials_source` file; put the test files there.

If the runner's dependencies, its browser or the browser's system libraries are missing, it replies `fatal` with `code: cli_runtime_unavailable` and the exact install command: run that command, then rerun `--check-config` before starting the runner. Switch to MCP only under `backend=auto`. Report any other `fatal` (a failed login, an unapproved identity provider, an application error) to the user as it is; never replace it with MCP or static inference. External identity challenges, MFA, and CAPTCHA require the user's interaction; never bypass them.

### MCP backend

When `backend=mcp` is selected, call an available Playwright browser tool with a no-op argument before interacting. Tool names vary by server build; use the exposed tools rather than hard-coding a prefix. Record a working prefix in `<paths.bdd_artifacts>/.session-state.md` under `mcp_browser_prefix:` and reuse it for the session. If the selected MCP backend is unavailable, stop and say so; do not silently switch to the CLI.

**Questions and example answers do not need a browser backend.** The stop above gates *running* a crawl, scan, re-scan, inventory or heal against the live app. When the user instead asks how something works, what an output looks like, or what this skill would produce from details they supply — a route, the elements on it, a changed selector, a failing scenario — answer from those details, with the PageObject / manifest / stub / report shape filled in, and add one line saying that a real run needs a browser backend. Stop only when the request is to actually run against the app and the selected backend is unavailable; after the stop message you may add one line naming the mode and scope you identified and what it will need (for HEALING, the failing scenario titles).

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

Skip `condition`-gated fields until the controlling field has the required value. After submit, probe each text input for special characters (`` <>'"&\` ``), oversized input (200+ chars), wrong type, and duplicate value; after each probe, run the core scan to capture error elements (in the profile `test_id_attribute`) visible only in error state and record them in `field_constraints[]`.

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
    ROUTE = "/checkout"

    def __init__(self, page, base_url=""):
        self.page = page
        self.confirm_button = page.get_by_test_id("confirm-order-btn")
        self.promo_input = page.get_by_test_id("promo-code-input")
        self.error_banner = page.get_by_test_id("error-banner")

    def confirm_order(self):
        self.confirm_button.click()

    def enter_promo_code(self, code):
        self.promo_input.fill(code)

    def assert_error_visible(self, msg):
        expect(self.error_banner).to_contain_text(msg)
```

Choose each locator by the constitution's ladder (C-01): `getByTestId` where the attribute exists, otherwise the best remaining rung (`getByRole` with name, then label/placeholder, then text) marked `@pending` (C-04). Flag fragile selectors with `# FRAGILE`, recommend adding the profile `test_id_attribute` (for example `data-cy='<descriptive-name>'`), and keep the current selector so authoring is not blocked.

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

5. Continue crawl.

**CAPTCHA:** pause, ask the user to solve it manually, continue after confirmation, record `action: captcha_solved`.

## EXPLORATORY INVENTORY mode (read-only)

Use it after long inactivity, or when the user suspects app-wide changes and wants the picture before any edit. It writes nothing: not `seed.yaml`, `manifest.json`, PageObjects, their headers, nor feature files. To record what it finds, offer a RE-SCAN.

1. **Baseline.** Load the Project Profile, `seed.yaml` and `manifest.json` read-only. Without a manifest, say so: every route reached is ADDED.
2. **Backend.** Select and verify the backend as above and authenticate. Take screenshots only when the user asks for them.
3. **Visit.** Go through the manifest's routes, then the same-origin links found on the pages visited (one level deep unless the user sets the scope). Before each route, report progress as `[<n>/<total>] <route>`.
4. **Stay read-only.** Navigate, and open and close tabs, menus and dialogs. Never fill or submit a form, and never click a control whose label suggests a change (Save, Submit, Create, Delete, Approve, Confirm, or similar).
5. **Compare** each route with the baseline:
   - **ADDED** — a route, a test id or a coverage gap the manifest does not have.
   - **CHANGED** — a recorded element whose tag or label differs, or a route whose title differs.
   - **MISSING** — a recorded test id not found on a route that was reached.
   - **NOT REACHED** — a manifest route that could not be visited (login, a missing parameter, an error such as a `goto` reply with `status` 403 or 404). Never report it as removed.
6. **Report** one table per route with these findings, then the totals and the next step per kind: RE-SCAN to record ADDED, CHANGED and MISSING; `data-cy-instrument` for new coverage gaps; HEALING when tests fail on a MISSING test id.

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

Read `manifest.json`. Sort by `last_scanned` ascending, `not_scanned` routes first.

```bash
python scripts/manifest_diff.py --manifest .copilot/bdd/manifest.json --root .
```

The script takes `--manifest`, `--root` (the project root the manifest's paths are relative to,
default `.`) and `--profile` (default: `.project-profile.yaml` next to the manifest). It always
reports both directions — manifest entries whose `pageobject_path` is missing on disk, and
PageObject files no manifest entry references — and exits 1 when it finds drift, 0 when manifest
and disk agree, and 2 when the Project Profile cannot be read (PyYAML is missing, or the file is not valid
YAML or UTF-8), which is no drift: fix that, do not re-scan. A path in `pageobjects_without_route` that is missing on disk is drift too. It looks
for unreferenced PageObjects (`*Page.*`, `*PageObject.*`) in the folders that hold the manifest's
PageObjects and helpers and in the profile's `paths.pageobjects`, not in the whole project, so an
application's own `*Page.tsx` components are not taken for them. There is no `--diff` or
`--pages-dir` option. When it reports `NO PAGEOBJECT FOLDER FOUND`, none of those folders exists:
ask the user whether the PageObjects moved or the project starts anew, and do not drop manifest
entries on your own.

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

`manifest.json` `routes` is a **JSON array** of route objects. Each entry uses normalized `test_id` for elements, `suggested_test_id` for gaps, a `scan_status` (`scanned` or `not_scanned`; absent means `scanned`), and a **string** `navigation_context`. A scanned route requires `title`, `pageobject_path`, `last_scanned`, `elements`, and `coverage_gaps`; a `not_scanned` route must not be assigned a fabricated title or scan evidence. Write `scan_status` on every route you add or update. Root-level `test_id_attribute` metadata maps normalized keys to the configured HTML attribute. The optional top-level `pageobjects_without_route` lists existing shared/helper PageObjects. The authoritative schema lives in [agentic-formats — manifest.json](../living-doc-shared/references/agentic-formats.md#manifestjson-exploration-manifest). Do not emit object-keyed routes, legacy attribute-specific keys, or object `navigation_context`.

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

In EXPLORATORY INVENTORY mode there is nothing to validate or canonicalize: skip this gate, because the mode writes no artifact. If a later RE-SCAN records the findings, run the gate then.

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
