# Constitution

Rules every skill and the `@living-doc-bdd-copilot` agent follow on each artifact they generate or
edit: PageObjects, step definitions, `.feature` files, test helpers. The goal is tests that survive
UI change and cost little to maintain. A skill that cannot follow a rule stops and reports the
gap. It never works around it silently.

Rules are numbered so a skill, an eval or a review comment can cite one (`C-03`).

## Rule table

Read this table before generating or editing an artifact; it is normally all you need. Open the
matching numbered section below only to cite a source, settle an edge case, or when a review
comment disputes a rule.

| Rule | Statement |
| --- | --- |
| C-01 | Locator ladder: `getByTestId` > `getByRole` > `getByLabel`/`getByPlaceholder` > `getByText` > CSS/XPath (last resort, `@pending`) |
| C-02 | Locators are strict: scope into a container, then `filter()`, before `.first()`/`.last()`/`.nth()` |
| C-03 | Hold a `Locator`, never an `ElementHandle`, across an action or re-render |
| C-04 | No test id yet: use the best remaining rung, mark `@pending data-cy: <name>`, log the gap to `coverage_gaps[]` |
| C-05 | No selectors on dynamic ids, CSS-in-JS class names or positional paths |
| C-06 | A fallback uses scoped `locator.or()` plus an identity assertion; no silent self-healing |
| C-10 | No hard waits: no `waitForTimeout` / `time.sleep` / `setTimeout` used as a delay |
| C-11 | Web-first assertions only; never a read-once `isVisible()`/`textContent()` inside `expect()` |
| C-12 | Poll non-DOM state: TypeScript uses `expect.poll`/`toPass()`; Python mirrors the value in the DOM, uses `wait_for_function()`, or the project's shared polling helper — never an ad hoc loop |
| C-13 | Wait for the data state (API response, app-ready attribute), not a spinner disappearing |
| C-14 | A partly loaded list needs a completion signal (`toHaveText`/`toHaveCount`), not "stopped growing" |
| C-15 | Unpredictable overlays use `addLocatorHandler`; never `if (await x.isVisible())` as a branch |
| C-16 | No `networkidle`, no `{ force: true }` |
| C-20 | Selectors live in PageObjects, never in steps |
| C-21 | Isolated scenarios: state in `World`/`context`, nothing module-level, no scenario-order dependency |
| C-22 | `.feature` files use business language only: no `data-cy`, locators or implementation detail |
| C-23 | Names say what, not how: no `btn1`, no `clickBtn()` |

**Sources.** Where the Playwright documentation says it, the rule links the page. A rule marked
*project convention* is this layer's own choice: the documentation does not state it, and the rule
rests on the resilience and maintenance goal above.

## Scope

- **New artifacts** follow every rule.
- **Edits to an existing artifact** apply the rules to the lines the skill changes or adds. A skill
  does not rewrite lines that already work. A violation it notices elsewhere in the file is
  reported once, in the skill's summary, and left in place.
- **Existing artifacts nobody edits** are out of scope. Adopting this file changes nothing in them.

Web UI tests (Playwright, TypeScript) follow all rules. Python/behave and API steps follow
C-10 to C-12 and C-20 to C-23.

## 1. Locators — full rules

**C-01 — Locator ladder.** Pick the first rung that identifies the element uniquely:

1. `getByTestId` — the explicit contract. Resolves to the Project Profile `test_id_attribute`
   (default `data-cy`). Used wherever the attribute exists in the application.
2. `getByRole(role, { name })`
3. `getByLabel` / `getByPlaceholder`
4. `getByText` — non-interactive elements only
5. CSS / XPath — last resort, only with `@pending` (C-04)

*Why this order (project convention).* A test id does not change with copy, translation, markup or
styling, and the Playwright docs call testing by test ids ["the most resilient way of
testing"](https://playwright.dev/docs/locators#locate-by-test-id). Rungs 2–4 are the
[user-facing locators the docs recommend](https://playwright.dev/docs/locators#quick-guide), in
the order that keeps them least tied to wording. The docs themselves give no ranking and note that
a test id "is not user facing", so the order is this layer's choice.

**C-02 — Scope before `.first()`.** Locators are
[strict](https://playwright.dev/docs/locators#strictness). On a violation, narrow to a container
(`getByRole('dialog').getByTestId(...)`), then `filter({ hasText | has })`. `.first()`, `.last()`
and `.nth()` last, with a comment saying why the order is stable; the docs
[do not recommend them](https://playwright.dev/docs/locators#strictness).

**C-03 — Keep locators, not handles.** Hold a `Locator`. Playwright
[re-resolves it on every action](https://playwright.dev/docs/locators). Never store an
`ElementHandle` across an action or a re-render.

**C-04 — Interim locator and `@pending`.** If the test id does not exist yet, use the best
remaining rung: the first of C-01 rungs 2, 3, 4, 5 that identifies the element, in that order.
Mark it `// @pending data-cy: <candidate-name>` and add the gap to `manifest.json`
`coverage_gaps[]` so `data-cy-instrument` can add the attribute. When the attribute lands, the
locator moves up to rung 1. Never write `'.css-class, [data-cy="x"]'` combos: they pass or fail
for the wrong reason (rule SS-01 in `gherkin-step`).

**C-05 — No generated selectors.** Never target dynamic ids, CSS-in-JS class names or positional
paths. The docs: ["Your DOM can easily change"](https://playwright.dev/docs/best-practices).

**C-06 — Fallbacks are declared and logged.** A fallback uses
[`locator.or()`](https://playwright.dev/docs/api/class-locator#locator-or) or a helper that logs
which candidate matched; `or()` can match several elements, so scope it (C-02). After a fallback,
confirm identity with an independent assertion. No silent self-healing: a healed locator is
proposed as a diff. *Project convention.*

## 2. Waiting and assertions — full rules

**C-10 — No hard waits.** Forbidden: `waitForTimeout`, `time.sleep`, `setTimeout` used as a
delay, any fixed pause. Playwright
[auto-waits before every action](https://playwright.dev/docs/actionability), and web assertions
retry. *Project convention* (the docs do not name `waitForTimeout`).

**C-11 — Web-first assertions.** Assert with `await expect(locator).toBeVisible() /
toHaveText() / toHaveCount() / toBeEnabled()…`. Never `expect(await locator.isVisible())` or
`expect(await locator.textContent())`: they read once and do not retry
([best practices](https://playwright.dev/docs/best-practices)).

**C-12 — Poll for non-DOM state.** For values outside the DOM (API result, file, counter):
- **TypeScript (Playwright Test)** uses
  [`expect.poll`](https://playwright.dev/docs/test-assertions#expectpoll) or
  [`expect(...).toPass()`](https://playwright.dev/docs/test-assertions#expecttopass), and passes an
  explicit timeout to `toPass`: its default is 0.
- **Python** has neither API ([Playwright Python ships no `expect.poll` or
  `to_pass`](https://playwright.dev/python/docs/test-assertions#auto-retrying-assertions)). Poll
  with [`expect(...).to_have_*`](https://playwright.dev/python/docs/test-assertions) against a DOM
  node that mirrors the value (C-13), or with
  [`page.wait_for_function()`](https://playwright.dev/python/docs/api/class-page#page-wait-for-function)
  when the value is reachable from page JavaScript. For state the page cannot see at all (a
  backend counter, a file on disk), use the project's one shared polling helper, not an ad hoc
  loop in the step; a skill that finds no such helper reports the gap instead of writing one.
Never a hand-written retry loop beyond that shared helper.

**C-13 — Wait for the data state, not the loader.** Wait for an API response
(`waitForResponse`, registered *before* the action that triggers it), an app-ready attribute or
the target element. A spinner disappearing does not prove the content is complete. *Project
convention.*

**C-14 — Lists need a completion signal.** For partly loaded lists, assert the final content
(`toHaveText([...])`, `toHaveCount(n)`). A count that "stopped growing" is the fallback and
carries a comment. *Project convention.*

**C-15 — Optional UI is handled, not raced.** Cookie banners, "new version" toasts and optional
dialogs use [`addLocatorHandler`](https://playwright.dev/docs/api/class-page#page-add-locator-handler)
for overlays that appear unpredictably, and an explicit wait for the ones that appear
predictably, as the docs advise. Never `if (await x.isVisible())` as a branch decision.

**C-16 — No `networkidle`, no `{ force: true }`.**
- `networkidle` is marked
  ["DISCOURAGED"](https://playwright.dev/docs/api/class-page#page-goto) in the API docs, which
  say to rely on web assertions instead.
- `force: true` skips
  [actionability checks](https://playwright.dev/docs/actionability#forcing-actions), including
  that the element receives the click. A test that forces the click passes while a user cannot
  click. Find out why the element is not actionable (overlay, hydration, disabled state).
  *Project convention* for the ban itself.

## 3. Structure — full rules

**C-20 — Selectors live in PageObjects.** Steps contain no selector, id or XPath. A UI step calls
a PageObject method; an API or non-UI step instead calls a domain-object method or a service
client. (Existing rule in `gherkin-step`.)

**C-21 — Isolated scenarios.** No state in module-level variables. Use `World` / `context`. A
scenario creates and cleans up its own data and does not depend on scenario order.

**C-22 — Business language in `.feature` files.** No `data-cy` names, locators or implementation
detail in AC text or scenarios.

**C-23 — Names say what, not how.** PageObject members: `submitOrderButton`, not `btn1`. Methods:
verbs that name the user intent (`submitOrder()`), not the mechanics (`clickBtn()`). No ids or
numbers in names.

## 4. Self-check

Before a skill reports done on a generated or edited artifact, it searches the lines it wrote for:
`waitForTimeout`, `sleep(`, `force: true`, `networkidle`, `.first()`, `.nth(`, `ElementHandle`,
`isVisible()` inside `if` / `expect(`, and a selector inside a step file. A hit on an absolute ban
(C-10, C-16) always needs a fix; no comment excuses it. Elsewhere, a hit needs a fix, or the
justifying comment the relevant rule itself allows (for example C-02's comment on a stable
`.first()`/`.nth()`).

Checks in `test_skill_doc_consistency.py` cover the examples inside every `SKILL.md`. The
`evals.json` of `gherkin-step` and `living-doc-pageobject-scan` cover what the skills generate.

## Changing this file

A new rule needs a documentation link or a stated reason (*project convention*), and a check in
`test_skill_doc_consistency.py` or an eval where it can be tested.
