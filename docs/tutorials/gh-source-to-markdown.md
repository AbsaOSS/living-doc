# Tutorial: GitHub Source Code → Markdown

## Purpose

This page is one complete workflow: GitHub source code to the technical project, the test catalog and the coverage
matrix in Markdown. Pull requests check changed living-documentation inputs; pushes and manual runs upload generated
documents as an artifact; published releases also attach release-view outputs to the release.

Use this when living documentation is authored [directly in code](../reference/authoring-formats.md) — today's
documentation source; issues are planned ([Choosing a documentation source](../guides/choosing-a-documentation-source.md)).

Read before: [Build a pipeline](../guides/build-a-pipeline.md) · Next: [Document types](../guides/living-doc-document-types.md)

## Contents

- [1. Prepare the inputs](#1-prepare-the-inputs)
- [2. Add the workflow](#2-add-the-workflow)
- [3. What happens on each run](#3-what-happens-on-each-run)
- [4. Verify](#4-verify)
- [5. Attach the documents to a release](#5-attach-the-documents-to-a-release)
- [6. Check a pull request before the merge](#6-check-a-pull-request-before-the-merge)
- [Related](#related)

## 1. Prepare the inputs

| Document type you want | What must be in the repo |
| --- | --- |
| [Technical project](../guides/living-doc-document-types.md#technical-project) | User Story headers in `.feature` files under `features/liv_doc_us/`, Functionality headers under `features/liv_doc_func/`, and Feature headers in PageObjects under `pages/`, in the [documented format](../reference/authoring-formats.md) |
| [Test catalog](../guides/living-doc-document-types.md#test-catalog) | Gherkin scenarios in the configured `.feature` paths, with `@AC:` tags |
| [Coverage matrix](../guides/living-doc-document-types.md#coverage-matrix) | Both of the above, with scenarios tagging the headers' acceptance-criterion IDs |

Other folders work too: change the paths in the workflow. `func-paths` and `pages-paths` are optional; remove either if
the folder does not exist, since every configured folder must
([repository entry](https://github.com/AbsaOSS/living-doc-collector-gh/blob/master/doc_source/README.md#repository-entry)).

When changing a source path, update it in all applicable places: the pull-request `paths` filter,
`doc-source-repositories`, and `ui-tests-repositories`. The project id and repository owner/name are configurable too.

## 2. Add the workflow

`.github/workflows/living-documentation.yml`:

```yaml
name: Living Documentation

on:
  workflow_dispatch:
    inputs:
      view:
        description: Documentation view to generate.
        required: true
        type: choice
        default: inner
        options:
          - inner
          - release
      release-version:
        description: Version for a manual release-view run (for example 1.2.3).
        required: false
        type: string
  pull_request:
    types: [opened, synchronize, reopened]
    paths:
      - .github/workflows/living-documentation.yml
      - living-doc-policy.yaml
      - features/liv_doc_us/**
      - features/liv_doc_func/**
      - pages/**
  push:
    branches: [main, 'support/*']
  release:
    types: [published]

permissions:
  contents: read

jobs:
  generate-living-documentation:
    permissions:
      contents: read
    runs-on: ubuntu-latest
    steps:
      - name: Check out source
        uses: actions/checkout@v7
        with:
          fetch-depth: 0
          persist-credentials: false

      - name: List pull request changed paths
        id: changed-paths
        if: ${{ github.event_name == 'pull_request' }}
        env:
          BASE: ${{ github.event.pull_request.base.sha }}
        run: |
          {
            echo 'paths<<EOF'
            git -c core.quotePath=false diff --name-only "$BASE...HEAD"
            echo 'EOF'
          } >> "$GITHUB_OUTPUT"

      - name: Set up Python
        uses: actions/setup-python@v7
        with:
          python-version: '3.14'

      - name: Require a version for a manual release view
        if: ${{ github.event_name == 'workflow_dispatch' && inputs.view == 'release' && inputs['release-version'] == '' }}
        run: |
          echo "::error::Set release-version when selecting the release view."
          exit 1

      - name: Check changed living documentation
        if: ${{ github.event_name == 'pull_request' }}
        uses: AbsaOSS/living-doc-collector-gh@v0.3.0
        with:
          project-id: your-project
          doc-check: true
          doc-source-repositories: |
            [
              {
                "organization-name": "${{ github.repository_owner }}",
                "repository-name": "${{ github.event.repository.name }}",
                "us-paths": ["${{ github.workspace }}/features/liv_doc_us"],
                "func-paths": ["${{ github.workspace }}/features/liv_doc_func"],
                "pages-paths": ["${{ github.workspace }}/pages"]
              }
            ]
          doc-check-changed-paths: ${{ steps.changed-paths.outputs.paths }}

      - name: Collect living documentation sources
        uses: AbsaOSS/living-doc-collector-gh@v0.3.0
        with:
          project-id: your-project
          doc-source: true
          doc-source-repositories: |
            [
              {
                "organization-name": "${{ github.repository_owner }}",
                "repository-name": "${{ github.event.repository.name }}",
                "us-paths": ["${{ github.workspace }}/features/liv_doc_us"],
                "func-paths": ["${{ github.workspace }}/features/liv_doc_func"],
                "pages-paths": ["${{ github.workspace }}/pages"]
              }
            ]
          ui-tests: true
          ui-tests-repositories: |
            [
              {
                "organization-name": "${{ github.repository_owner }}",
                "repository-name": "${{ github.event.repository.name }}",
                "paths": [
                  "${{ github.workspace }}/features/liv_doc_us",
                  "${{ github.workspace }}/features/liv_doc_func"
                ]
              }
            ]

      - name: Normalize living documentation
        uses: AbsaOSS/living-doc-toolkit@v0.2.0
        with:
          command: normalize-docs
          input: output/collector-gh/doc-source/doc-source.json
          output: output/toolkit/generator-ready.json
          view: ${{ inputs.view || (github.event_name == 'release' && 'release') || 'inner' }}

      - name: Normalize UI tests
        uses: AbsaOSS/living-doc-toolkit@v0.2.0
        with:
          command: normalize-tests
          input: output/collector-gh/doc-source/doc-source.json
          tests-input: output/collector-gh/ui-tests/ui-tests.json
          output: output/toolkit/ui-test-catalog.json
          view: ${{ inputs.view || (github.event_name == 'release' && 'release') || 'inner' }}

      - name: Build coverage matrix
        uses: AbsaOSS/living-doc-toolkit@v0.2.0
        with:
          command: coverage-matrix
          input: output/collector-gh/doc-source/doc-source.json
          tests-input: output/collector-gh/ui-tests/ui-tests.json
          output: output/toolkit/coverage-matrix.json
          view: ${{ inputs.view || (github.event_name == 'release' && 'release') || 'inner' }}

      - name: Generate the technical project
        id: generate-technical-project
        uses: AbsaOSS/living-doc-generator-markdown@v0.2.0
        with:
          document-type: technical-project
          source-path: output/toolkit/generator-ready.json
          output-path: output/generator-markdown
          release-version: ${{ inputs['release-version'] || github.event.release.tag_name }}

      - name: Generate the test catalog
        id: generate-test-catalog
        uses: AbsaOSS/living-doc-generator-markdown@v0.2.0
        with:
          document-type: ui-test-catalog
          source-path: output/toolkit/ui-test-catalog.json
          output-path: output/generator-markdown
          release-version: ${{ inputs['release-version'] || github.event.release.tag_name }}

      - name: Generate the coverage matrix
        id: generate-coverage-matrix
        uses: AbsaOSS/living-doc-generator-markdown@v0.2.0
        with:
          document-type: coverage-matrix
          source-path: output/toolkit/coverage-matrix.json
          output-path: output/generator-markdown
          release-version: ${{ inputs['release-version'] || github.event.release.tag_name }}

      - name: Validate generated outputs
        shell: bash
        env:
          DOCUMENTATION_VIEW: ${{ inputs.view || (github.event_name == 'release' && 'release') || 'inner' }}
          RELEASE_VERSION: ${{ inputs['release-version'] || github.event.release.tag_name }}
          TECHNICAL_PROJECT_DIR: ${{ steps.generate-technical-project.outputs.output-path }}
          TEST_CATALOG_DIR: ${{ steps.generate-test-catalog.outputs.output-path }}
          COVERAGE_MATRIX_DIR: ${{ steps.generate-coverage-matrix.outputs.output-path }}
        run: |
          if [[ "$DOCUMENTATION_VIEW" == "release" ]]; then
            version="${RELEASE_VERSION#v}"
            document_suffix="release-v${version}"
          else
            document_suffix="inner"
          fi
          test -s "$TECHNICAL_PROJECT_DIR/technical-project-${document_suffix}.md"
          test -s "$TEST_CATALOG_DIR/ui-test-catalog-${document_suffix}.md"
          test -s "$COVERAGE_MATRIX_DIR/coverage-matrix-${document_suffix}.md"
          test -s output/toolkit/coverage-matrix.json

      - name: Upload generated documents and coverage
        uses: actions/upload-artifact@v7
        with:
          name: living-documentation-${{ github.event_name }}-${{ github.run_id }}
          path: |
            ${{ steps.generate-technical-project.outputs.output-path }}/technical-project-*.md
            ${{ steps.generate-test-catalog.outputs.output-path }}/ui-test-catalog-*.md
            ${{ steps.generate-coverage-matrix.outputs.output-path }}/coverage-matrix-*.md
            output/toolkit/coverage-matrix.json
          if-no-files-found: error

  publish-release-documentation:
    if: ${{ github.event_name == 'release' }}
    needs: generate-living-documentation
    permissions:
      contents: write
    runs-on: ubuntu-latest
    steps:
      - name: Download generated documents and coverage
        uses: actions/download-artifact@v7
        with:
          name: living-documentation-${{ github.event_name }}-${{ github.run_id }}
          path: output/living-documentation

      - name: Attach release documents and coverage
        env:
          GH_TOKEN: ${{ github.token }}
          RELEASE_TAG: ${{ github.event.release.tag_name }}
        run: |
          version="${RELEASE_TAG#v}"
          document_suffix="release-v${version}"
          gh release upload "$RELEASE_TAG" \
            "output/living-documentation/generator-markdown/technical-project-${document_suffix}.md" \
            "output/living-documentation/generator-markdown/ui-test-catalog-${document_suffix}.md" \
            "output/living-documentation/generator-markdown/coverage-matrix-${document_suffix}.md" \
            "output/living-documentation/toolkit/coverage-matrix.json" \
            --repo "$GITHUB_REPOSITORY" \
            --clobber
```

Before running this workflow:

- Replace `your-project` with your project's id ([Project id](https://github.com/AbsaOSS/living-doc-utilities/blob/master/docs/contracts/pipeline-rules.md#project-id)).
- The repository owner and name default to GitHub's event context. If your sources are in another repository, set its owner and name in the collector inputs.
- Set the source directories in `pull_request.paths`, `doc-source-repositories` and `ui-tests-repositories`; keep these paths consistent.
- Ensure every configured directory exists. Remove unused `func-paths` or `pages-paths`, and remove their matching UI-test or pull-request paths where applicable.
- Change `push.branches` to the branches that should generate documentation.
- For a manual release-view run, provide `release-version` such as `1.2.3`. A published release uses its tag.
- Keep the collector, toolkit and generator on compatible releases. See the [`collector-gh`](https://github.com/AbsaOSS/living-doc-collector-gh/blob/master/docs/action.md#inputs), [`toolkit`](https://github.com/AbsaOSS/living-doc-toolkit/blob/master/docs/action.md#inputs) and [`generator-markdown`](https://github.com/AbsaOSS/living-doc-generator-markdown/blob/master/docs/action.md#inputs) input references.

## 3. What happens on each run

| Event | View and result |
| --- | --- |
| Pull request | Checks changed inputs, then generates the inner view and uploads an artifact. |
| Push to `main` or `support/*` | Generates the inner view and uploads an artifact. |
| Manual run | Defaults to `inner`; choose `release` and provide `release-version` for a versioned artifact. |
| Published release | Generates the release view using the release tag, uploads an artifact, and attaches its outputs to the release. |

The pipeline itself is **collect → normalize → generate**:

1. `collector-gh` writes `doc-source.json` and `ui-tests.json` under `output/collector-gh/`.
2. `toolkit` writes `generator-ready.json`, `ui-test-catalog.json` and `coverage-matrix.json` under
   `output/toolkit/` ([Data flows — Commands](../reference/data-flows.md#commands)).
3. `generator-markdown` reads those three toolkit files and writes the Markdown documents under
   `output/generator-markdown/`. Each generator step also writes a `.run-report.json` beside its document
   ([`generator-markdown` files](https://github.com/AbsaOSS/living-doc-generator-markdown/blob/master/docs/action.md#files)).
4. The generation job validates that the three Markdown documents and `coverage-matrix.json` are non-empty, then
   uploads the Markdown files and matrix JSON as a run-specific artifact. It does not commit generated files.

The workflow and generation job have `contents: read`; only the release-publishing job has `contents: write`. Checkout
credentials are not persisted, and the release upload uses the job's `GITHUB_TOKEN` through `GH_TOKEN`.

## 4. Verify

Download the artifact from the workflow run. It contains three Markdown files and `toolkit/coverage-matrix.json`:

| View | Markdown files |
| --- | --- |
| Inner | `technical-project-inner.md`, `ui-test-catalog-inner.md`, `coverage-matrix-inner.md` |
| Release for `v1.2.0` | `technical-project-release-v1.2.0.md`, `ui-test-catalog-release-v1.2.0.md`, `coverage-matrix-release-v1.2.0.md` |

The three `.run-report.json` files are generated but are not included in this artifact. A run that warns or fails names a
code: [Error codes](../reference/errors.md). The documents rendered over the testbed in both views are in
[`docs/_integration/go-no-go/testbed-core/`](../_integration/go-no-go/testbed-core/release/generator-markdown/technical-project-release-v0.1.0.md).

## 5. Attach the documents to a release

The `publish-release-documentation` job runs only for the `release` event. It downloads the artifact from the
generation job and attaches the three release-view Markdown files and `coverage-matrix.json` with `gh release upload`.
The release tag supplies `release-version`; a tag `v1.2.0` produces filenames ending in `release-v1.2.0.md`
([`generator-markdown` files](https://github.com/AbsaOSS/living-doc-generator-markdown/blob/master/docs/action.md#files)).
The upload uses `--clobber`, so rerunning the workflow replaces existing assets with the same names. A manual run that
selects the release view creates an artifact only; it does not attach files to a release.

The release event checks out the released tag, so the documents describe the code being published. `published` also
fires for pre-releases; change the event type if pre-release attachments are not wanted. The workflow must be available
for the release event, and an immutable release may reject assets after publication.

## 6. Check a pull request before the merge

The `Check changed living documentation` step runs `collector-gh`'s `doc-check` mode on pull requests. It reports
findings on their source lines and fails on the policy's configured codes
([Documentation Check mode](https://github.com/AbsaOSS/living-doc-collector-gh/blob/master/doc_check/README.md)).

- The pull-request `paths` filter lists the configured source folders, the policy file, and the workflow itself. Keep
  it in sync with the paths the collector reads.
- `fetch-depth: 0` brings the base commit for the diff. `core.quotePath=false` keeps non-ASCII paths unquoted in the
  newline-delimited changed-path list.
- The mode skips changed paths outside the configured source folders and deleted files; if none remain, it passes
  ([Changed paths](https://github.com/AbsaOSS/living-doc-collector-gh/blob/master/doc_check/README.md#changed-paths)).
- Otherwise it reports findings in changed files and broken relations among all the files it reads.
- Each finding is a log line and a row in the job summary, and an annotation on its line while GitHub's limit lasts
  ([Report](https://github.com/AbsaOSS/living-doc-collector-gh/blob/master/doc_check/README.md#report)).
- The check writes nothing. The same run continues through generation in the inner view and uploads its artifact.
- A required check skipped by the `paths` filter stays pending and blocks the merge; remove that filter if the check
  must run on every pull request.

### The policy file

`living-doc-policy.yaml`, at the repository root, names the codes that only warn. Without it, every code of the default
fail list fails ([Policy file](https://github.com/AbsaOSS/living-doc-utilities/blob/master/docs/check.md#policy-file)).

```yaml
check:
  warn:            # these codes still print, but no longer fail
    - LEGACY_AC_STATE
```

- Here a criterion in a retired state only warns, while the project moves to the four states
  ([`LEGACY_AC_STATE`](../reference/errors.md#codes)).
- A code under `warn:` still shows in the log and the summary, and the step passes on it.
- To relax another code, add it to the list; to make a code fail again, remove it.
- A code outside the default fail list, or another key under `check:`, fails the step with `INVALID_CONFIGURATION`.
- The check reads the policy only when a header changes, so a pull request that changes only the policy passes.

### Example: a broken criterion header

In the testbed's
[FUNC-008](https://github.com/AbsaOSS/living-doc-testbed/blob/master/projects/core/tests/e2e/features/liv_doc_func/func-008-sort-results.feature),
a pull request drops the hyphen from one criterion's header line:

```diff
-#   AC:FUNC-008-02 (v1.0.0 - active)
+#   AC:FUNC-008-02 (v1.0.0 active)
```

The check fails, and the step's log reads:

```text
projects/core/tests/e2e/features/liv_doc_func/func-008-sort-results.feature:16: MALFORMED_AC Acceptance criterion failed validation: state: Input should be 'planned', 'in_review', 'active' or 'deprecated'. Fix: Write 'AC:<id> (v<major.minor.patch> - <state>)', or 'AC:<id> (planned)' for a backlog criterion.
projects/core/tests/e2e/features/liv_doc_func/func-008-sort-results.feature:17: AUTHORING_WARNING Line of a dropped acceptance criterion is not read. Fix: Put the line under the field it belongs to, or remove it: nothing reads it.
projects/core/tests/e2e/features/liv_doc_func/func-008-sort-results.feature:18: AUTHORING_WARNING Line of a dropped acceptance criterion is not read. Fix: Put the line under the field it belongs to, or remove it: nothing reads it.
```

- The testbed's folders sit under `projects/core/tests/e2e/`, so its `paths:` and `*-paths` start with that prefix.
- Each path in the log starts at the repository root.
- Line 16 is no criterion any more, so lines 17 and 18, its description, belong to no field.
- All three fail under the default policy; fixing line 16 clears them all.
- Without the check, the generated documents warn `MALFORMED_AC` and drop the criterion.

## Related

- [GitHub Issues → Markdown](gh-issues-to-markdown.md) — the same output from issues instead of code *(planned)*
- [GitHub Source → PDF](gh-source-to-pdf.md) — same inputs, PDF output *(planned)*
- [Authoring formats](../reference/authoring-formats.md) — the source-code format being mined
- [Living Documentation Document Types](../guides/living-doc-document-types.md)
