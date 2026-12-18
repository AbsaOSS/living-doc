# Living Doc PageObject Scan Skill

The `living-doc-pageobject-scan` skill discovers your webapp's UI surfaces, generates Playwright PageObject classes, and heals selector drift in failing tests.

---

## What it does

The skill produces PageObject classes and a manifest:

| Output | When |
| -------- | ------ |
| **PageObject classes** | One per screen/page, with element selectors and action methods |
| **manifest.json** | Inventory of routes, linked Features, element status |
| **Selector fixes** | Ranked by reliability: `getByTestId()` → `getByRole()` → CSS |
| **Reports** | Missing `data-cy` attributes, elements requiring manual fixes |

---

## When to trigger it

```
scan this webapp
generate page objects
crawl the UI
first scan
bootstrap pageobjects
re-scan
refresh manifest
heal failing tests
failing tests
selector drift
test failures
```

---

## Four modes

| Mode | Time | When |
| ------- | ------ | ------ |
| **CREATE** | 30–45 min | First scan; bootstrap all PageObjects |
| **EXPLORATORY INVENTORY** | 10–20 min | Long inactivity or app-wide changes; read-only: reports what differs and writes no artifact |
| **RE-SCAN** | 20–30 min | UI changed; new Feature shipped |
| **HEALING** | 10–15 min | Tests failing; fix broken selectors only |

## Browser backends

The bundled CLI is the default for live scans. Select `backend=mcp` to use Playwright MCP explicitly; `backend=auto` is an opt-in fallback that uses MCP only when the CLI runtime is unavailable. An authentication or application failure is not a reason to switch backends.

### Bundled CLI

The runner, its lockfile and a `.gitignore` for its `node_modules/` are part of the `living-doc-pageobject-scan` skill. Resolve the installed skill directory, then install its dependencies and Chromium once, and again after a kit update that changes `scripts/package-lock.json`:

```bash
npm --prefix "<skill_dir>/scripts" ci
npm --prefix "<skill_dir>/scripts" exec -- playwright install chromium
```

From the consuming project root, validate the seed/profile/manifest wiring and start the persistent browser session:

```bash
node "<skill_dir>/scripts/bdd-rescan-cli.mjs" --project-root "$PWD" --check-config
node "<skill_dir>/scripts/bdd-rescan-cli.mjs" --project-root "$PWD"
```

No Playwright dependency, scanner script, or npm command is added to the consuming project. The CLI reads the Project Profile, seed, manifest (when there is one), and credentials locally; it emits redacted JSON-line progress and keeps one browser context open. It finds the app's login form by its password field; when it cannot, set `app.login_test_ids` in `seed.yaml`, and `app.login_path` when the login page is not where the landing route redirects. It fills credentials only on the app's own origin: for OAuth/OIDC, add the user-confirmed identity-provider origin to `app.auth_allowed_origins` and run it with `--headed`, so the user completes the sign-in. Give it a dedicated test account, never a personal or production one. Use `--diagnostic-auth` for redacted same-origin request diagnostics. Never bypass MFA or CAPTCHA. Details: the skill's [Bundled CLI setup](../../.claude/skills/living-doc-pageobject-scan/SKILL.md#bundled-cli-setup).

### MCP

Use the browser tools only when `backend=mcp` is explicitly selected. Verify the selected server is available before navigating; if it is not, stop and report that backend as unavailable.

---

## Related skills

- [Data-Cy Instrument](./data-cy-instrument.md) — add missing test IDs to templates
- [Living Doc Create Feature](./living-doc-create-feature.md) — document discovered surfaces
- [Living Doc Scenario Creator](./living-doc-scenario-creator.md) — create scenarios using PageObjects
- [Gherkin Step Definitions](./gherkin-step.md) — wire PageObjects into step code
- [BDD Maintain](./bdd-maintain.md) — clean up PageObjects after features are deprecated

---

## Helper scripts

The bundled Playwright CLI and its pinned Node dependencies are in `.claude/skills/living-doc-pageobject-scan/scripts/`.
Install and launch them as described in the skill's [Browser backend selection](../../.claude/skills/living-doc-pageobject-scan/SKILL.md#browser-backend-selection) section. They run from a consuming project root and do not require scanner dependencies in that project's package.

Two Python utilities are also available there:

- **manifest_diff.py** — compare before/after manifests to track route and element changes
- **validate_artifacts.py** — verify PageObject classes and manifest schema compliance

---

## Testing Evals

This skill has **24 test cases** covering:

- CREATE mode: bootstrap PageObjects from scratch
- RE-SCAN mode: refresh manifest after UI changes
- HEALING mode: fix selector drift in failing tests
- EXPLORATORY INVENTORY mode: read-only route and coverage report
- Browser backend selection: the bundled CLI by default, explicit MCP, and the `auto` fallback
- Element harvesting and selector ranking
