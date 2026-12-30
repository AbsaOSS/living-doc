# .github

Parent: [../CONTEXT.md](../CONTEXT.md)

## Purpose

CI workflows, the PR template, issue templates, CODEOWNERS and Dependabot.

## Workflows

| Workflow | Runs on | Does |
| --- | --- | --- |
| `examples-check.yml` | push to `master` and PRs touching `README.md`, `CONTRIBUTING.md`, `docs/**`, `tests/examples/**`, `tests/docs/**`, `tests/integration/**`, `tests/testbed/**` | `tests/examples/examples_check.py` (the corpus, then the authoring guide's pairs against `living-doc-utilities`' normalisation cases at the installed version's tag, and `docs/reference/errors.md` against its code registry), then pytest over `tests/examples/`, `tests/docs/` (the page rules over every page, and the retired-names and debt-overview checks' tests), `tests/integration/` (the local integration runner's offline refusals; no workflow runs the runner) and `tests/testbed/` (a test written ahead and a skipped scenario: the toolkit testbed check's expected warnings, and the collector check's floor, offline); Python 3.14 |
| `retired-names.yml` | push to `master`, PRs (no path filter); manual dispatch | clones `collector-gh`, `toolkit` and `generator-markdown` at their pins in `tests/collector/collector-pins.env`, then `tests/docs/retired_names_check.py --strict` over them and the checkout; Python 3.14 |
| `real-collector.yml` | push to `master` and PRs touching `docs/examples/**`, `tests/**`; manual dispatch | two jobs on the pinned collector and toolkit: `real-collector-snapshot` and `testbed-collector-stage` ([tests/README.md § The workflow](../tests/README.md#the-workflow)) |
| `debt-overview.yml` | PRs touching `docs/_backlog/debt-overview.md` or its check (not `tests/docs/pages.py`, whose effect on the parse `examples-check.yml`'s offline test covers); manual dispatch; weekly | `tests/docs/debt_overview_check.py` against the seven repositories' open tech-debt and epic issues; on drift a scheduled run's `report` job, the only one with `issues: write`, opens or comments on the open `type:documentation` issue titled "Bring the debt overview in line with the open issues"; Python 3.14 |
| `agentic-tests.yml` | push to `master` and PRs touching `agentic/**` (`agentic/.claude/**` and `agentic/.github/**` named too) or the two canon pages it copies, or `packs.txt` | canon-copy check, the agd pack check (agd 0.5.1, SHA-256 pinned; needs the release tags), Python script tests on 3.10 and 3.14, bundled scan CLI test on Node 22 with Chromium under xvfb, skill format validation |
| `python-quality.yml` | push to `master`, PRs (no path filter); manual dispatch | four independent matrix jobs (`fail-fast: false`), the targets of `make qa`: `lint` (Ruff incl. `S` and `C90`), `format-check`, `types` (mypy), `coverage` (unit suites with an 80 % floor; not `tests/integration/`, which runs in `examples-check.yml`, nor the three stage scripts only `real-collector.yml` runs); Python 3.14, pinned by `requirements-dev.txt` |
| `python-audit.yml` | PRs touching a requirements file, the `Makefile` or the workflow; weekly; manual dispatch | `make audit` (`pip-audit` over `requirements-dev.txt`) and `make audit-skill-lint` (over `agentic/requirements-skill-lint.txt`), each reported on its own; non-blocking by design: it writes a job summary and a warning, never fails, and is outside `make qa` |
| `link-check.yml` | push to `master`, PRs; lychee runs only when a `*.md` changed | PR/push checks changed Markdown via `lychee --hidden --files-from`; a manual run checks all tracked Markdown if the previous commit changed Markdown. Lychee uses `--include-fragments`, per-host concurrency 1 and a 1s interval; this repository's `blob/master` links are remapped to the checkout, and external GitHub Markdown blobs to raw content to avoid intermittent 503s while retaining heading checks |
| `check-pr-requirements.yml` | PRs, except Dependabot's | title, ticket in branch, body sections, closing keyword |
| `check_pr_release_notes.yml` | PRs to `master` | release notes present |
| `release_draft.yml` | manual, with a tag name; fails unless run from `master` | tag check, release notes, draft release |
| `aquasec-night-scan.yml` | nightly | security scan |
| `agd-update.yml` | weekly, manual | `agd update` of the agentic setup; opens a PR that closes an issue |

## Conventions

- Pin every `uses:` to a full commit SHA with a trailing version comment; never relax a pin to a tag. Some steps still use tags (for example `actions/setup-python@v7`); pin any step you add.
- Dependabot (`dependabot.yml`) bumps the `github-actions` pins and two npm packages under `agentic/`: the PageObject scan CLI's, which ships to projects (a bump that changes its `package-lock.json` is a manual step in the release notes), and the Shop eval fixture's, which does not.
- A path filter is a contract: one that misses a file the job reads silently skips the check. When a job starts reading a new path, add it to the filter.
- The PR rules in `check-pr-requirements.yml` (`title-formats: issue-number`, `branch-require-ticket`, `description-required-sections`) match `CONTRIBUTING.md` and the PR template; change them together. Dependabot's pull requests skip the job; the comment on its `if:` says why and how.
- The Feature and Documentation issue forms require "What Must Work", and the Documentation form also requires "Acceptance Criteria": [CONTRIBUTING.md § Planning ecosystem work](../CONTRIBUTING.md#planning-ecosystem-work) asks both of every issue.
- Every task form asks for the canon criterion the same section requires: the Feature and Documentation forms as their last acceptance criterion, the Spike form in its required "Acceptance Criteria", and the Operative, Technical Debt, Bug and DevOps forms in a required "Canon Check".

## Invariants and gotchas

- `debt-overview.yml`'s weekly schedule is that check's own (owner decision); it commits nothing.
- `real-collector.yml` has no schedule, and none is to be added (owner decision). A testbed merge triggers nothing: dispatch the workflow by hand to read a new testbed `master`.
- `testbed-collector-stage` checks out `AbsaOSS/living-doc-testbed` at `master`, never a SHA.
- A `v*` tag is also the agentic layer's agd release, installed into users' projects: `release_draft.yml` tags only `master`, and the `Release tags` ruleset (repository settings, not in git) blocks moving or deleting a `v*` tag.
- AbsaOSS/living-doc#97 gives every `living-doc*` repository the same release-notes configuration; change it in all of them together. It is `release_draft.yml`'s `release-notes-title` and its options `chapters` through `row-format-link-pr`, `check_pr_release_notes.yml`'s `skip-labels` (`no RN,pr:no-release-notes`), and both workflows' `permissions:`. Every chapter but Silent-live names both label schemes (`bug` and `type:bug`, …). `skip-labels` takes no space after a comma: `release-notes-presence-check` v0.4.0 splits it without stripping, unlike the generator's lists.
- How `generate-release-notes` v1.3.3 sorts: it adds an issue's type, lowercased, to its labels (`Tech debt` → `tech debt`). It skips by labels on the issue only; a PR's skip label counts only on a PR that closes no issue. A closed issue with no PR goes under "Closed Issues without Pull Request ⚠️" whatever its labels, unless a skip label drops it. `duplicity-scope` covers only the ⚠️ chapters: an issue with two chapters' labels shows in both, marked 🔔.
- `link-check.yml` checks `https://github.com/AbsaOSS/living-doc/blob/master/…` links against the checkout (`--remap`), because the generated agentic copies and the skills link the canon absolutely and a new page is not on `master` until merged. A local lychee run needs it too, with the checkout's path for `${{ github.workspace }}`: the command is in `AGENTS.md` § Commands.
