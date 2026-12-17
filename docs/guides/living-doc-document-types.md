# Living Documentation Document Types

## Purpose

This page is how to choose a document: what each of the three document types answers, what it is built from and
what it needs.

The pipeline produces **three kinds of document**. Each is a distinct dataset with its own
prerequisites, and each is rendered as **Markdown** by pointing a generator at it; PDF output is planned.

Read before: [Build a pipeline](build-a-pipeline.md) · Next: [Rendering rules](../reference/rendering-rules.md)

- For the entities these are built from (User Story, Feature, Functionality, AC), see [Glossary](../reference/glossary.md).
- For the file formats a collector mines, see [Authoring formats](../reference/authoring-formats.md).
- For what each view shows and how coverage is counted, see [Rendering rules](../reference/rendering-rules.md).
- For a minimal, copyable input corpus feeding all three document types, see [`docs/examples/`](../examples/README.md).
- To choose Markdown vs PDF, see [Build a pipeline — Choose a generator](build-a-pipeline.md#choose-a-generator).

## Contents

- [At a glance](#at-a-glance)
- [Technical project](#technical-project)
- [Test catalog](#test-catalog)
- [Coverage matrix](#coverage-matrix)
- [Prerequisite matrix](#prerequisite-matrix)
- [Related](#related)

## At a glance

| Document type | Answers | Built from | Needs |
| --- | --- | --- | --- |
| [Technical project](#technical-project) | *What are we building, and what's the status?* | User Stories, Features, Functionalities + their ACs | One collector source |
| [Test catalog](#test-catalog) | *What behaviours do our tests cover?* | Gherkin `.feature` files | Gherkin scenarios in the repo |
| [Coverage matrix](#coverage-matrix) | *Which acceptance criteria actually have a test?* | Technical project **×** test catalog | Both of the above, for the same project |

Everything here is **mined, never hand-edited as output** — you maintain the *inputs* (source-code
header blocks and `.feature` files; issues are planned); the pipeline regenerates the document on every run.

---

## Technical project

The catalog of **what the system is** — every User Story, the Features that satisfy it, the
Functionalities under each Feature, and the acceptance criteria at each level, with version and
status.

**Structure**

```
User Story  (US-nnn)  — actor, capability, business value, authored status, ACs
  └─ Feature  (FEAT-nnn)  — a system surface (page, API), owner; state derived from its Functionalities
       └─ Functionality  (FUNC-nnn)  — one atomic behaviour, authored status, ACs
```

See the [relationship diagram](../reference/glossary.md#relationship-diagram) for the full model.

**Built from** — one of:

| Input | Collector mode | Status |
| --- | --- | --- |
| Source-code header blocks (see [Authoring formats](../reference/authoring-formats.md)) | `collector-gh` `doc-source` | Available |
| GitHub issues labelled as US / Feature / Functionality | `collector-gh` `doc-issues` | Planned |
| Azure DevOps work items | `collector-ad` `work-items` | Planned |

GitHub issues and Azure DevOps work items as documentation sources are planned; their layout is fixed already: [GitHub issue-body layout](../reference/authoring-formats.md#github-issue-body-layout).

**Prerequisites** — a collector source, nothing else. This is the base document; the other two build
on it.

**Worked example** — the entities `US-001` / `FEAT-001` / `FUNC-001` / `FUNC-002` in
[`docs/examples/`](../examples/README.md) (`gh-issues/` as issue bodies, `gherkin/` + `pageobject/`
as source-code headers), plus `FEAT-002`, the `API` Feature `FUNC-002` depends on — an issue body
only, because an API contract anchor carries no living-doc header yet.

**Two views.** The same technical project is generated in one of two views: **inner**, for team-internal
planning and traceability, and **release**, a delivery record shared outside the team. What each shows and
drops, and what was not loaded from the input, is in [Rendering rules](../reference/rendering-rules.md#views).

The view is a filter over the same mined data — no separate authoring. The `toolkit`'s `normalize-docs`
command applies it when it writes the generator input; the `toolkit` step's `view` input selects it, `inner` by
default ([Data flows — Views](../reference/data-flows.md#views)).

The applied view is recorded in the generator input's `document` block: `document.view` holds the
view, and `document.selection_summary` counts the entities and acceptance criteria the filter kept and
dropped. See [`living-doc-utilities`' artifact rules — The metadata envelope](https://github.com/AbsaOSS/living-doc-utilities/blob/master/docs/contracts/artifact-rules.md#the-metadata-envelope).

**Generator input:** `document-type: technical-project`, reading `generator-ready.json`, which the
`toolkit`'s `normalize-docs` writes from `doc-source.json` — never raw collector output.

---

## Test catalog

The list of **behaviours the automated tests document**: the User Stories and Functionalities the tests link, each
criterion with its tests, and then every test by its feature file. The layout was agreed on
[#155](https://github.com/AbsaOSS/living-doc/issues/155).

**Structure**

```
User Stories, then Functionalities           the entities the tests' @AC: tags link
  └─ Entity
       └─ Criterion (its state)  ── the tests that link it
Tests by feature file
  └─ Feature file  (its Background: once)
       └─ Test  (its tags, its Rule: and the rule's background, its steps as written)
Not linked to an entity  (inner view only)   each feature file whose tests link no criterion, with its test count
```

- A test is grouped by the entities its `@AC:` tags link. Only the `@AC:` tag links a test to a criterion; the
  `# AC:` comment above a scenario is documentation for the reader
  ([Glossary — Acceptance Criterion](../reference/glossary.md#acceptance-criterion-ac)).
- A feature file none of whose tests links a criterion is in no chapter. The inner view lists it with its number of
  tests; the release view leaves it out.
- The release view drops each link to a `planned` or `in_review` criterion, and the test stays in its feature file
  ([Rendering rules — Test catalog](../reference/rendering-rules.md#test-catalog)).
- A test tagged `@skip` says it covers nothing: its criteria show as skipped, not counted, as in the coverage matrix
  ([Rendering rules — Coverage](../reference/rendering-rules.md#coverage)).

**Built from** — Gherkin `.feature` files in the living-doc directories
(`features/liv_doc_us/`, `features/liv_doc_func/` by default), mined by `collector-gh`'s `ui-tests`
mode (Available).

**Prerequisites** — `.feature` files that follow the [feature-file header format](../reference/authoring-formats.md#1-user-story-in-a-gherkin-feature-file)
and carry `@AC:` tags. A test catalog can be produced without a technical project, but it is far more
useful alongside one.

**Worked example** — [`docs/examples/gherkin/`](../examples/gherkin/): the two `.feature` files and
their `@AC:` tagged scenarios.

**Generator input:** `document-type: ui-test-catalog`, reading `ui-test-catalog.json`, which the
`toolkit`'s `normalize-tests` writes from `ui-tests.json` and `doc-source.json`, the second for each criterion's
state — never raw collector output.

---

## Coverage matrix

The **cross-reference between acceptance criteria and tests** — for every AC in the technical
project, whether a scenario in the test catalog covers it, and which one. This is what surfaces
*gaps* (ACs with no test) and *orphans* (scenarios not tied to any AC).

**Structure** — a matrix of `AC ID × scenario`, with a verdict per AC and a coverage summary for each
User Story and Functionality and for the whole matrix. Which criteria are counted, and how each verdict
and the summary are reached, is in [Rendering rules — Coverage](../reference/rendering-rules.md#coverage).

**Built from** — the technical project (`doc-source.json`: User Stories, Features, Functionalities +
ACs) **and** the test catalog (`ui-tests.json`: scenarios + `@AC:` tags), joined by
[`living-doc-toolkit`](https://github.com/AbsaOSS/living-doc-toolkit)'s `coverage-matrix` command.

**Prerequisites** — **both** other document types, and they must describe **the same project**:

- a technical project with ACs assigned stable IDs,
- a test catalog whose scenarios tag those same AC IDs,
- one project and one documentation file: the technical project comes from exactly one documentation
  file, and the tests may come from any repository of the same project (see
  [`living-doc-utilities`' pipeline rules — One project, one pipeline, one documentation source](https://github.com/AbsaOSS/living-doc-utilities/blob/master/docs/contracts/pipeline-rules.md#one-project-one-pipeline-one-documentation-source)).

**Worked example** — the [`docs/examples/`](../examples/README.md) corpus is a complete coverage-matrix
input: `AC:US-001-01`, `AC:US-001-04` and `AC:FUNC-001-01` are covered by scenarios, while
`AC:US-001-02` and `AC:FUNC-001-02` are declared with no scenario (uncovered). `AC:FUNC-001-03` is
partially covered: one of its three `rule` values has a scenario, **1/3**. The matrix's input for it —
the three values, and the one scenario linked to `minimum-length` — is in the corpus's collector
snapshots; the matrix itself is in
[`_expected/toolkit/gh-headers/coverage-matrix.json`](../examples/_expected/toolkit/gh-headers/coverage-matrix.json) (see
[What the corpus mines to](../examples/README.md#what-the-corpus-mines-to-_expected)). The `planned` ACs
(`AC:US-001-03`, `AC:FUNC-002-01`) are not counted either way.

**Generator input:** `document-type: coverage-matrix`, reading `coverage-matrix.json`, which the
`toolkit`'s `coverage-matrix` writes from `doc-source.json` and `ui-tests.json` — never raw collector
output.

---

## Prerequisite matrix

| To produce… | You need | Which in turn needs |
| --- | --- | --- |
| Technical project | A collector source: source code (issues and work items are planned) | Entities authored in the [documented format](../reference/authoring-formats.md) |
| Test catalog | Gherkin `.feature` files with `@AC:` tags | nothing further |
| Coverage matrix | Technical project **+** test catalog, same project | Both of the above; AC IDs consistent across the two |

## Related

- [Build a pipeline — Choose a generator](build-a-pipeline.md#choose-a-generator) — Markdown, or PDF once it lands, for any of these
- [Build a pipeline](build-a-pipeline.md) — assemble the pipeline
- [Living Documentation in 5 Minutes](../introduction/quickstart.md) — the fast path
- [`docs/examples/`](../examples/README.md) — reference input files for each document type
