# Constitution

Rules every skill and the `@living-doc-bdd-copilot` agent enforce on each artifact they
generate or edit: PageObjects, step definitions, `.feature` files, test helpers. A skill that
cannot follow a rule stops and reports the gap. It never works around it silently.

Rules are numbered so a skill, an eval or a review comment can cite one (`C-03`).
Each rule names the Playwright catalog entry it comes from, where one exists.

Scope: web UI tests (Playwright, TypeScript). Python/behave and API steps follow C-20 to C-23 only.

## 1. Locators

**C-01 — Locator ladder.** Pick the first rung that identifies the element uniquely:

1. `getByRole(role, { name })`
2. `getByLabel` / `getByPlaceholder`
3. `getByText` (non-interactive elements only)
4. `getByTestId` — the explicit contract, resolves to Project Profile `test_id_attribute`
   (default `data-cy`)
5. CSS / XPath — last resort, only with `@pending` (C-04)

Catalog: B01.

A scan that records an element only by its test id (`manifest.json` `elements[].test_id`) emits
rung 4 for it. When the scan also sees a role and accessible name, it emits rung 1 and keeps the
test id as the documented fallback.

**C-02 — Scope before `.first()`.** On a strict-mode violation, narrow to a container
(`getByRole('dialog').getByRole(...)`), then `filter({ hasText | has })`, then add a test id.
`.first()` / `.nth()` last, with a comment saying why order is stable. Catalog: B02, B03.

**C-03 — Keep locators, not handles.** Hold a `Locator`. Never store an `ElementHandle` across
an action or a re-render. Catalog: O06.

**C-04 — Pending marker, no fallback combos.** If the right rung does not exist yet, use the
most stable interim locator and mark it `// @pending data-cy: <name>`, then log the gap in
`manifest.json` `coverage_gaps[]`. Never write `'.css-class, [data-cy="x"]'` combos: they pass
or fail for the wrong reason. (Rule SS-01 in `gherkin-step`.)

**C-05 — No generated selectors.** Never target dynamic ids, CSS-in-JS classes or positional
paths. Catalog: O24.

**C-06 — Fallbacks are declared and logged.** A fallback uses `locator.or()` or a `resolve`
helper that logs which candidate matched. After a fallback, confirm identity with an
independent assertion. No silent self-healing: a healed locator is proposed as a diff. Catalog:
O21, O22, O23, O28.

## 2. Waiting and assertions

**C-10 — No hard waits.** Forbidden: `waitForTimeout`, `time.sleep`, `setTimeout` used as a
delay, any fixed pause. Catalog: A-category.

**C-11 — Web-first assertions.** Assert with `await expect(locator).toBeVisible() /
toHaveText() / toHaveCount() / toBeEnabled()…`. Never `expect(await locator.isVisible())`
or `expect(await locator.textContent())`: they read once and do not retry.

**C-12 — Poll for non-DOM state.** For values outside the DOM (API result, file, counter) use
`expect.poll(...)` or `expect(async () => {...}).toPass()` with an explicit timeout. Never a
hand-written retry loop.

**C-13 — Wait for the signal, not the loader.** Wait for the data state: an API response
(`waitForResponse` registered *before* the trigger), an app-ready attribute, or the target
element. A spinner disappearing is not proof the content is complete. Catalog: O04, O09, O10.

**C-14 — Lists need a completion signal.** For partly loaded lists, assert the final content
(`toHaveText([...])`, `toHaveCount(n)`). Stabilisation of the count alone ("stopped growing")
is the fallback and carries a comment. Catalog: O03.

**C-15 — Optional UI is handled, not raced.** Cookie banners, "new version" toasts and
optional dialogs use `addLocatorHandler` or `locator.or()`. Never `if (await x.isVisible())`
as a branch decision. Catalog: O02, O07.

**C-16 — No `{ force: true }`, no `networkidle`.** Both hide real problems. If the element is
not actionable, find out why (hydration, overlay). Catalog: O05.

## 3. Structure

**C-20 — Selectors live in PageObjects.** Steps contain no selector, id or XPath. A step calls
a PageObject method. (Existing rule in `gherkin-step`.)

**C-21 — Isolated scenarios.** No state in module-level variables. Use `World` / `context`.
A scenario creates and cleans up its own data and does not depend on scenario order.

**C-22 — Business language in `.feature` files.** No `data-cy` names, locators or
implementation detail in AC text or scenarios.

**C-23 — Names say what, not how.** PageObject members: `submitOrderButton`, not `btn1`.
Methods: verbs that name the user intent (`submitOrder()`), not the mechanics (`clickBtn()`).
Step phrases follow the Project Profile conventions. No ids or numbers in names.

## 4. Self-check

Before a skill reports done on a generated artifact, it greps its own output for:
`waitForTimeout`, `sleep(`, `force: true`, `networkidle`, `.first()`, `.nth(`,
`ElementHandle`, `isVisible()` inside `if` / `expect(`, and a selector inside a step file.
Each hit needs a justifying comment or a fix. `test_skill_doc_consistency.py` checks the
hard-wait and `force` patterns in every example a SKILL.md shows.

## Changing this file

A new rule needs a catalog entry or a real incident behind it, and a check in `test_skill_doc_consistency.py` where it can be tested.
