#
# Copyright 2026 ABSA Group Limited
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
#
"""Tests for tests/examples/examples_check.py — the docs/examples corpus validator.

Run: ``python -m pytest tests/examples/test_examples_check.py`` (needs pytest + PyYAML;
see tests/examples/requirements-examples-check.txt).
Each mutation test copies the real corpus, breaks one thing, and asserts the check
reports it by file + rule.
"""

from __future__ import annotations

import functools
import re
import shutil
from importlib.metadata import version
from pathlib import Path

import pytest
import yaml
from examples_check import (
    AC_TAG_RE,
    AUTHORING_GUIDE,
    CASES_URL,
    ERRORS_PAGE,
    FEATURE_STOP_RE,
    FEATURE_STRIP_RE,
    Corpus,
    SourceFormat,
    _criteria,
    _decomment_block,
    _normalized,
    _report_rewrites,
    check_authoring_guide,
    check_corpus,
    check_error_codes,
    check_feature_levels,
    main,
)
from living_doc_utilities.authoring import normalize
from living_doc_utilities.contracts.codes import ALL_CODES

REPO_ROOT = Path(__file__).resolve().parents[2]
REAL_EXAMPLES = REPO_ROOT / "docs" / "examples"
REAL_GUIDE = REPO_ROOT / AUTHORING_GUIDE
REAL_ERRORS_PAGE = REPO_ROOT / ERRORS_PAGE
UTILITIES_VERSION = version("living-doc-utilities")
US_FEATURE = "gherkin/liv_doc_us/us-001-customer-login.feature"
FUNC_FEATURE = "gherkin/liv_doc_func/func-001-validate-password-strength.feature"
FUNC2_FEATURE = "gherkin/liv_doc_func/func-002-reject-breached-password.feature"
PAGEOBJECT = "pageobject/LoginPage.ts"
FEAT3_PAGEOBJECT = "pageobject/RegistrationPage.ts"
US_ISSUE = "gh-issues/us-001-customer-login.md"
FEAT_ISSUE = "gh-issues/feat-001-login-page.md"
API_FEAT_ISSUE = "gh-issues/feat-002-breached-password-check.md"
FEAT3_ISSUE = "gh-issues/feat-003-registration-page.md"
FUNC_ISSUE = "gh-issues/func-001-validate-password-strength.md"
FUNC2_ISSUE = "gh-issues/func-002-reject-breached-password.md"


@pytest.fixture
def corpus_dir(tmp_path: Path) -> Path:
    dest = tmp_path / "docs" / "examples"
    dest.parent.mkdir(parents=True)
    shutil.copytree(REAL_EXAMPLES, dest)
    return dest


def findings_for(corpus_dir: Path) -> list:
    return check_corpus(corpus_dir)


def test_pristine_corpus_passes() -> None:
    assert findings_for(REAL_EXAMPLES) == [], "the committed corpus must validate clean"


def test_missing_required_header_field_fails(corpus_dir: Path) -> None:
    target = corpus_dir / US_FEATURE
    kept = [ln for ln in target.read_text(encoding="utf-8").splitlines() if not ln.strip().startswith("# status:")]
    target.write_text("\n".join(kept) + "\n", encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(US_FEATURE in f.file and "status" in f.rule for f in findings), findings


def test_undeclared_ac_tag_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace(
        "@AC:FUNC-001-01/aspect:minimum-length",
        "@AC:FUNC-001-99/aspect:minimum-length",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(FUNC_FEATURE in f.file and "FUNC-001-99" in f.rule for f in findings), findings


def test_unknown_aspect_value_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace(
        "@AC:FUNC-001-01/aspect:character-classes",
        "@AC:FUNC-001-01/aspect:entropy-score",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any("entropy-score" in f.rule for f in findings), findings


def test_ac_tag_with_two_params_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace(
        "@AC:FUNC-001-03/rule:minimum-length",
        "@AC:FUNC-001-03/rule:minimum-length/aspect:minimum-length",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(FUNC_FEATURE in f.file and "more than one variant parameter" in f.rule for f in findings), findings


def test_ac_with_aspect_and_keyword_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace(
        "#     - rule: minimum-length, character-classes, no-username\n",
        "#     - rule: minimum-length, character-classes, no-username\n#     - Aspect: minimum-length\n",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(
        f.rule.startswith("MALFORMED_AC: FUNC-001-03: ")
        and "declares its variants more than once (rule, Aspect)" in f.rule
        for f in findings
    ), findings


def test_ac_with_two_aspects_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace(
        "#     - Aspect: minimum-length, character-classes, no-username\n",
        "#     - Aspect: minimum-length, character-classes, no-username\n#     - Aspect: maximum-length\n",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(
        FUNC_FEATURE in f.file
        and f.rule.startswith("MALFORMED_AC: FUNC-001-01: ")
        and "declares its variants more than once (Aspect, Aspect)" in f.rule
        for f in findings
    ), findings


def test_ac_with_two_keywords_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = (
        target.read_text(encoding="utf-8")
        .replace(
            "Shows the failed {rule} under the password field.",
            "Shows the failed {rule} under the {field}.",
        )
        .replace(
            "#     - rule: minimum-length, character-classes, no-username\n",
            "#     - rule: minimum-length, character-classes, no-username\n#     - field: password\n",
        )
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(
        f.rule.startswith("MALFORMED_AC: FUNC-001-03: ")
        and "declares its variants more than once (rule, field)" in f.rule
        for f in findings
    ), findings


def test_keyword_bullet_without_placeholder_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace("Shows the failed {rule} under", "Shows the failed rule under")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(
        f.rule.startswith("UNPARSED_AC_LINE: FUNC-001-03: ") and "Bullet 'rule' is not a keyword" in f.rule
        for f in findings
    ), findings


def test_reserved_aspect_keyword_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace("{rule}", "{aspect}").replace("#     - rule:", "#     - aspect:")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any("'aspect' is reserved" in f.rule for f in findings), findings


def test_keyword_name_not_kebab_case_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = (
        target.read_text(encoding="utf-8")
        .replace("{rule}", "{failed_rule}")
        .replace("#     - rule:", "#     - failed_rule:")
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(
        "keyword 'failed_rule' of FUNC-001-03 is not one lowercase kebab-case name" in f.rule for f in findings
    ), findings


def test_keyword_spelled_unlike_its_placeholder_fails(corpus_dir: Path) -> None:
    # `ac_grammar` folds case, `-`, `_` and space, so it reads `- Rule:` under `{rule}` as the keyword
    # without a warning: the one spelling is checked here, on the bullet as written.
    _mutate(corpus_dir, FUNC_FEATURE, "#     - rule:", "#     - Rule:")

    findings = findings_for(corpus_dir)
    assert any(
        FUNC_FEATURE in f.file
        and f.line == 19
        and f.rule == "keyword 'Rule' of FUNC-001-03 is not one lowercase kebab-case name"
        for f in findings
    ), findings
    assert not any(f.rule.startswith(("MALFORMED_AC", "UNPARSED_AC_LINE")) for f in findings), findings


def test_tag_name_spelled_unlike_the_keyword_fails(corpus_dir: Path) -> None:
    # The link the pipeline parses keeps no name and folds its case: the tag is read as written.
    _mutate(corpus_dir, FUNC_FEATURE, "@AC:FUNC-001-03/rule:minimum-length", "@AC:FUNC-001-03/Rule:minimum-length")

    findings = findings_for(corpus_dir)
    assert any(
        FUNC_FEATURE in f.file and "'@AC:FUNC-001-03/Rule:minimum-length'" in f.rule and "tag format" in f.rule
        for f in findings
    ), findings


@pytest.mark.parametrize("value", ["entropy-score", "Minimum-Length"])
def test_keyword_tag_undeclared_value_fails(corpus_dir: Path, value: str) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace(
        "@AC:FUNC-001-03/rule:minimum-length", f"@AC:FUNC-001-03/rule:{value}"
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(f"'{value}' is not a declared value of 'rule' on FUNC-001-03" in f.rule for f in findings), findings


@pytest.mark.parametrize(
    ("tag", "wrong"),
    [
        ("@AC:FUNC-001-03/rule:minimum-length", "@AC:FUNC-001-03/rul:minimum-length"),
        ("@AC:FUNC-001-03/rule:minimum-length", "@AC:FUNC-001-03/aspect:minimum-length"),
        ("@AC:FUNC-001-01/aspect:minimum-length", "@AC:FUNC-001-01/rule:minimum-length"),
    ],
)
def test_tag_param_other_than_the_declared_variant_fails(corpus_dir: Path, tag: str, wrong: str) -> None:
    target = corpus_dir / FUNC_FEATURE
    target.write_text(target.read_text(encoding="utf-8").replace(tag, wrong), encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(f.rule.startswith(wrong) and "declares its values as" in f.rule for f in findings), findings


def test_variant_tag_on_ac_without_variants_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace(
        "  @AC:FUNC-001-03/rule:minimum-length\n",
        "  @AC:FUNC-001-03/rule:minimum-length\n  @AC:FUNC-001-02/rule:minimum-length\n",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any("FUNC-001-02 declares no variants" in f.rule for f in findings), findings


def test_bare_tag_on_ac_with_variants_passes(corpus_dir: Path) -> None:
    # a bare tag covers the whole AC, every value at once - e.g. a data-driven scenario
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace("@AC:FUNC-001-03/rule:minimum-length", "@AC:FUNC-001-03")
    target.write_text(text, encoding="utf-8")

    assert findings_for(corpus_dir) == []


def test_dangling_parent_link_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace("parent:    FEAT-001", "parent:    FEAT-404")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any("FEAT-404" in f.rule for f in findings), findings


def test_broken_ac_grammar_fails(corpus_dir: Path) -> None:
    target = corpus_dir / US_FEATURE
    text = target.read_text(encoding="utf-8").replace("AC:US-001-02 (v1.0.0 - active)", "AC:US-001-02 (1.0 active)")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(US_FEATURE in f.file and f.rule.startswith("MALFORMED_AC: US-001-02: ") for f in findings), findings


@pytest.mark.parametrize("bad_id", ["FEAT-001-02", "JIRA-12-01"])
def test_ac_header_with_non_owner_prefix_fails(corpus_dir: Path, bad_id: str) -> None:
    target = corpus_dir / US_FEATURE
    text = target.read_text(encoding="utf-8").replace(
        "#   AC:US-001-02 (v1.0.0 - active)", f"#   AC:{bad_id} (v1.0.0 - active)"
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(
        US_FEATURE in f.file and f.rule == "MALFORMED_AC: Acceptance-criterion header is malformed." for f in findings
    ), findings


@pytest.mark.parametrize("bad_id", ["FEAT-001-01", "JIRA-12-01"])
def test_ac_tag_with_non_owner_prefix_fails(corpus_dir: Path, bad_id: str) -> None:
    target = corpus_dir / US_FEATURE
    text = target.read_text(encoding="utf-8").replace("  @AC:US-001-01\n", f"  @AC:{bad_id}\n")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(US_FEATURE in f.file and f"@AC:{bad_id}" in f.rule and "tag format" in f.rule for f in findings), (
        findings
    )


@pytest.mark.parametrize("ac_id", ["US-001-01", "FUNC-001-01"])
def test_ac_header_accepts_owner_prefix(ac_id: str) -> None:
    entity_id = ac_id.rsplit("-", 1)[0]
    header = (
        f"# ====\n# LIVING DOC — {entity_id} · Example\n# ====\n# status: active\n"
        f"#\n# acceptance_criteria:\n#\n#   AC:{ac_id} (v1.0.0 - active)\n"
        "#     - The outcome holds.\n# ====\n"
    )
    corpus = Corpus()
    frame = _normalized(header, SourceFormat.FEATURE_HEADER, entity_id.split("-")[0], corpus, "x")
    acs = _criteria(frame, entity_id, corpus, "x")
    assert [ac.id for ac in acs] == [ac_id] and corpus.findings == []


@pytest.mark.parametrize("ac_id", ["US-001-01", "FUNC-001-01"])
def test_ac_tag_accepts_owner_prefix(ac_id: str) -> None:
    m = AC_TAG_RE.match(f"@AC:{ac_id}/aspect:minimum-length")
    assert m is not None and m.group("id") == ac_id


def test_ac_tag_accepts_kebab_case_keyword_name() -> None:
    m = AC_TAG_RE.fullmatch("@AC:US-001-01/required-field:username-input")
    assert m is not None
    assert (m.group("param"), m.group("value")) == ("required-field", "username-input")


def test_issue_body_extra_heading_fails(corpus_dir: Path) -> None:
    target = corpus_dir / "gh-issues/us-001-customer-login.md"
    text = target.read_text(encoding="utf-8") + "\n## Implementation Notes\n\nnope\n"
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any("Implementation Notes" in f.rule for f in findings), findings


def test_coverage_pair_broken_when_every_ac_covered(corpus_dir: Path) -> None:
    # tag every countable (non-planned) declared AC, leaving none uncovered corpus-wide;
    # the planned ACs (US-001-03, FUNC-002-01) are excluded from the invariant either way
    target = corpus_dir / US_FEATURE
    target.write_text(
        target.read_text(encoding="utf-8").replace(
            "  @AC:US-001-01\n",
            "  @AC:US-001-01\n  @AC:US-001-02\n",
        ),
        encoding="utf-8",
    )
    func = corpus_dir / FUNC_FEATURE
    func.write_text(
        func.read_text(encoding="utf-8").replace(
            "  @AC:FUNC-001-01/aspect:minimum-length\n",
            "  @AC:FUNC-001-01/aspect:minimum-length\n  @AC:FUNC-001-02\n",
        ),
        encoding="utf-8",
    )

    findings = findings_for(corpus_dir)
    assert any("coverage-pair" in f.rule for f in findings), findings


def test_pageobject_missing_required_field_fails(corpus_dir: Path) -> None:
    target = corpus_dir / PAGEOBJECT
    kept = [ln for ln in target.read_text(encoding="utf-8").splitlines() if not ln.lstrip(" *").startswith("route:")]
    target.write_text("\n".join(kept) + "\n", encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(PAGEOBJECT in f.file and "route" in f.rule for f in findings), findings


def test_pageobject_status_field_fails(corpus_dir: Path) -> None:
    target = corpus_dir / PAGEOBJECT
    text = target.read_text(encoding="utf-8").replace(
        " * surface_type:          UI\n",
        " * surface_type:          UI\n * status:                active\n",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(PAGEOBJECT in f.file and "status:" in f.rule for f in findings), findings


def test_pageobject_deprecated_at_field_fails(corpus_dir: Path) -> None:
    # The source-code twin of test_feat_deprecated_at_heading_fails: a Feature has no deprecation
    # date, so the PageObject form has no place for it either.
    target = corpus_dir / PAGEOBJECT
    text = target.read_text(encoding="utf-8").replace(
        " * surface_type:          UI\n",
        " * surface_type:          UI\n * deprecated_at:         2026-09-15\n",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    match = [f for f in findings if PAGEOBJECT in f.file and "deprecated_at:" in f.rule]
    assert match, findings
    # The hint must use the header's own syntax, not the issue body's headings.
    assert "'deprecation_reason:'" in match[0].hint, match[0].hint


def test_pageobject_stub_reason_is_optional(corpus_dir: Path) -> None:
    target = corpus_dir / PAGEOBJECT
    kept = [
        ln
        for ln in target.read_text(encoding="utf-8").splitlines()
        if not ln.lstrip(" *").startswith("stub-reason:")
        and not ln.lstrip(" *").startswith("documented from the interface spec")
    ]
    target.write_text("\n".join(kept) + "\n", encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert not any(PAGEOBJECT in f.file for f in findings), findings


def test_pageobject_surface_type_service_fails(corpus_dir: Path) -> None:
    target = corpus_dir / PAGEOBJECT
    text = target.read_text(encoding="utf-8").replace(
        " * surface_type:          UI\n",
        " * surface_type:          Service\n",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(PAGEOBJECT in f.file and "is not 'UI'" in f.rule for f in findings), findings


def test_pageobject_surface_type_api_fails(corpus_dir: Path) -> None:
    target = corpus_dir / PAGEOBJECT
    text = target.read_text(encoding="utf-8").replace(
        " * surface_type:          UI\n",
        " * surface_type:          API\n",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(PAGEOBJECT in f.file and "is not 'UI'" in f.rule for f in findings), findings


def test_missing_project_profile_fails(corpus_dir: Path) -> None:
    (corpus_dir / "project-profile" / ".project-profile.yaml").unlink()
    findings = findings_for(corpus_dir)
    assert any(".project-profile.yaml" in f.file for f in findings), findings


def test_missing_us_status_heading_fails(corpus_dir: Path) -> None:
    target = corpus_dir / US_ISSUE
    text = target.read_text(encoding="utf-8").replace("## Status\n\nactive\n\n", "")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(
        US_ISSUE in f.file and "required '## Status' heading missing for a US issue body" in f.rule for f in findings
    ), findings


def test_missing_func_status_heading_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_ISSUE
    text = target.read_text(encoding="utf-8").replace("## Status\n\nactive\n\n", "")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(
        FUNC_ISSUE in f.file and "required '## Status' heading missing for a FUNC issue body" in f.rule
        for f in findings
    ), findings


def test_feat_status_heading_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FEAT_ISSUE
    text = target.read_text(encoding="utf-8") + "\n## Status\n\nactive\n"
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    match = [
        f
        for f in findings
        if FEAT_ISSUE in f.file and "'## Status' has no place in the FEAT issue-body layout" in f.rule
    ]
    assert match, findings
    # The hint is per heading, so assert this heading's own advice - not the other's.
    assert "remove the heading" in match[0].hint, match[0].hint


def test_feat_surface_type_worker_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FEAT_ISSUE
    text = target.read_text(encoding="utf-8").replace("## Surface Type\n\nUI\n", "## Surface Type\n\nWorker\n")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(FEAT_ISSUE in f.file and "is not documented" in f.rule and "Worker" in f.rule for f in findings), (
        findings
    )


def test_feat_deprecated_at_heading_fails(corpus_dir: Path) -> None:
    # A Feature has no deprecation date, so the heading has no home here.
    target = corpus_dir / FEAT_ISSUE
    text = target.read_text(encoding="utf-8") + "\n## Deprecated At\n\n2026-09-15\n"
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    match = [
        f
        for f in findings
        if FEAT_ISSUE in f.file and "'## Deprecated At' has no place in the FEAT issue-body layout" in f.rule
    ]
    assert match, findings
    # The hint is user-facing tool output and the whole point of the per-heading dict: a Feature
    # author must be told to keep the two fields that stay authored, not given the `## Status`
    # advice to remove the heading.
    assert "has no deprecation date" in match[0].hint, match[0].hint
    assert "keep '## Deprecation Reason'" in match[0].hint, match[0].hint


def test_us_deprecated_at_heading_accepted(corpus_dir: Path) -> None:
    # `## Deprecated At` stays optional on a User Story. Swap it in for `## Not In Scope` rather
    # than adding it alongside, so the file keeps exactly one optional field extension.
    target = corpus_dir / US_ISSUE
    text = target.read_text(encoding="utf-8").replace(
        "## Not In Scope\n\n- Social-identity (OAuth) sign-in — tracked separately as US-002.\n",
        "## Deprecated At\n\n2026-09-15\n",
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert not any("Deprecated At" in f.rule for f in findings), findings


def test_notes_heading_is_optional(corpus_dir: Path) -> None:
    # The corpus's single `## Notes` instance lives in the FEAT issue body (its presence is
    # covered by test_pristine_corpus_passes); dropping it must change nothing.
    target = corpus_dir / FEAT_ISSUE
    text = target.read_text(encoding="utf-8")
    target.write_text(text[: text.index("\n## Notes\n")] + "\n", encoding="utf-8")

    assert findings_for(corpus_dir) == []


def test_notes_heading_is_not_an_optional_field_extension(corpus_dir: Path) -> None:
    # `## Notes` is exempt from the one-extension rule: FUNC already spends its extension on
    # `## Rationale`, and a second entity type carrying `## Notes` must still validate clean.
    target = corpus_dir / FUNC_ISSUE
    text = target.read_text(encoding="utf-8") + (
        "\n## Notes\n\n- The complexity policy is owned by the account service; this check mirrors it client-side.\n"
    )
    target.write_text(text, encoding="utf-8")

    assert findings_for(corpus_dir) == []


def test_us_notes_heading_accepted(corpus_dir: Path) -> None:
    # The third entity type. The User Story is the strongest case for the one-extension exemption:
    # `us-001` already spends its extension on `## Not In Scope`, so `## Notes` arrives alongside it.
    target = corpus_dir / US_ISSUE
    text = target.read_text(encoding="utf-8") + (
        '\n## Notes\n\n- The customer-facing name of this flow is "Sign in"; the test suite uses the US title.\n'
    )
    target.write_text(text, encoding="utf-8")

    assert findings_for(corpus_dir) == []


def test_deprecation_reason_heading_accepted(corpus_dir: Path) -> None:
    target = corpus_dir / FEAT_ISSUE
    text = target.read_text(encoding="utf-8").replace(
        "## External Dependencies\n\nauth-api", "## Deprecation Reason\n\nSuperseded by the passkey sign-in surface."
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert not any("Deprecation Reason" in f.rule for f in findings), findings


def test_superseded_by_heading_accepted(corpus_dir: Path) -> None:
    target = corpus_dir / FEAT_ISSUE
    text = target.read_text(encoding="utf-8").replace(
        "## External Dependencies\n\nauth-api", "## Superseded By\n\nthe passkey sign-in surface"
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert not any("Superseded By" in f.rule for f in findings), findings


def test_unknown_ac_state_fails(corpus_dir: Path) -> None:
    target = corpus_dir / US_FEATURE
    text = target.read_text(encoding="utf-8").replace(
        "AC:US-001-02 (v1.0.0 - active)", "AC:US-001-02 (v1.0.0 - shipped)"
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(
        US_FEATURE in f.file
        and f.rule.startswith("MALFORMED_AC: US-001-02: ")
        and "state: Input should be 'planned', 'in_review', 'active' or 'deprecated'" in f.rule
        for f in findings
    ), findings


def test_non_canonical_dash_in_entity_name_fails(corpus_dir: Path) -> None:
    # The Gherkin `Feature:` line alone: no frame `normalize` rewrites holds it, and the banner's title
    # (line 2) is left as written, so this finding comes from the `Feature:` line or from nothing.
    _mutate(
        corpus_dir,
        FUNC_FEATURE,
        "Feature: Login Page - Validate Password Strength",
        "Feature: Login Page \u2014 Validate Password Strength",
    )

    findings = findings_for(corpus_dir)
    match = [f for f in findings if FUNC_FEATURE in f.file]
    assert [(f.line, f.rule) for f in match] == [
        (24, "NON_CANONICAL_FORM: normalize rewrites the entity name on the 'Feature:' line (entity_name_dash)")
    ], findings
    assert "'Feature: Login Page - Validate Password Strength'" in match[0].hint, match[0].hint


# --- NON_CANONICAL_FORM: a line `normalize` would rewrite, in each authored format ----------------


@pytest.mark.parametrize(
    ("path", "old", "new", "rule", "line"),
    [
        # `.feature` header: an AC header's separator, state case and version form, a bullet marker
        (
            US_FEATURE,
            "#   AC:US-001-02 (v1.0.0 - active)",
            "#   AC:US-001-02 (v1.0.0 – active)",
            "ac_header_separator",
            16,
        ),
        (US_FEATURE, "#   AC:US-001-02 (v1.0.0 - active)", "#   AC:US-001-02 (v1.0.0 - Active)", "state_casing", 16),
        (US_FEATURE, "#   AC:US-001-03 (v1.1.0 - planned)", "#   AC:US-001-03 (v1.1 - planned)", "version_form", 20),
        (US_FEATURE, "#   - Registered customers", "#   • Registered customers", "bullet_marker", 6),
        # `.feature` scenario body: the `# AC:` comment over a scenario
        (
            US_FEATURE,
            "  # AC:US-001-01 (v1.0.0 - active) - valid",
            "  # AC:US-001-01 (v1.0.0 — active) - valid",
            "ac_header_separator",
            34,
        ),
        # issue body: an AC sub-heading
        (
            US_ISSUE,
            "### AC:US-001-02 (v1.0.0 - active)",
            "### AC:US-001-02 (v1.0.0 – active)",
            "ac_header_separator",
            29,
        ),
        # `.feature` header: the banner's title, a dash in the entity name
        (
            FUNC_FEATURE,
            "FUNC-001 · Login Page - Validate Password Strength",
            "FUNC-001 · Login Page — Validate Password Strength",
            "entity_name_dash",
            2,
        ),
        # PageObject header: the banner's title
        (PAGEOBJECT, "FEAT-001 · Login Page", "FEAT-001 – Login Page", "title_id_separator", 2),
    ],
)
def test_line_normalize_rewrites_fails(corpus_dir: Path, path: str, old: str, new: str, rule: str, line: int) -> None:
    _mutate(corpus_dir, path, old, new)

    findings = findings_for(corpus_dir)
    assert any(
        path in f.file and f.line == line and f.rule == f"NON_CANONICAL_FORM: normalize rewrites this line ({rule})"
        for f in findings
    ), findings
    # `ac_grammar` reads the normalised text, so a variant it can rewrite is no grammar failure too.
    assert not any(f.rule.startswith("MALFORMED_AC") for f in findings), findings


def test_every_change_normalize_records_is_reported() -> None:
    # `normalize` records only the lines it rewrites (living-doc-utilities#231). One it records with its text
    # unchanged would be a regression there, which the check reports instead of hiding.
    corpus = Corpus()

    _report_rewrites(
        [normalize.Change(7, "ac_header_separator", "# AC:US-001-01", "# AC:US-001-01")], corpus, "x.feature"
    )

    assert [(f.line, f.rule) for f in corpus.findings] == [
        (7, "NON_CANONICAL_FORM: normalize rewrites this line (ac_header_separator)")
    ]


def test_non_canonical_issue_title_fails(corpus_dir: Path) -> None:
    _mutate(corpus_dir, US_ISSUE, "Title: US-001 · Customer Login", "Title: US-001 — Customer Login")

    findings = findings_for(corpus_dir)
    match = [
        f
        for f in findings
        if US_ISSUE in f.file
        and f.line == 3
        and f.rule == "NON_CANONICAL_FORM: normalize rewrites the issue title (title_id_separator)"
    ]
    assert match, findings
    assert "'US-001 · Customer Login'" in match[0].hint, match[0].hint


def test_version_less_non_planned_ac_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC_FEATURE
    text = target.read_text(encoding="utf-8").replace("AC:FUNC-001-02 (v1.0.0 - active)", "AC:FUNC-001-02 (active)")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(
        FUNC_FEATURE in f.file
        and f.rule.startswith("MALFORMED_AC: FUNC-001-02: ")
        and "version is required unless state is 'planned'" in f.rule
        for f in findings
    ), findings


def test_backlog_ac_without_version_is_accepted(corpus_dir: Path) -> None:
    # Drop the target version from a `planned` AC in both of its forms: it becomes a backlog
    # AC, which the grammar accepts with no version at all.
    for path in (US_FEATURE, US_ISSUE):
        target = corpus_dir / path
        target.write_text(
            target.read_text(encoding="utf-8").replace("AC:US-001-03 (v1.1.0 - planned)", "AC:US-001-03 (planned)"),
            encoding="utf-8",
        )

    assert findings_for(corpus_dir) == []


def test_pair_with_different_ac_sets_fails(corpus_dir: Path) -> None:
    target = corpus_dir / US_ISSUE
    text = target.read_text(encoding="utf-8") + (
        "\n### AC:US-001-05 (v1.0.0 - active)\n\n- A customer can sign out from the account dashboard.\n"
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any("PAIR_MISMATCH" in f.rule and "different AC set" in f.rule for f in findings), findings


def test_pair_required_content_mismatch_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FEAT_ISSUE
    text = target.read_text(encoding="utf-8").replace("Identity Team", "Platform Team")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any("PAIR_MISMATCH" in f.rule and "owners" in f.rule for f in findings), findings


def test_two_optional_field_extensions_fail(corpus_dir: Path) -> None:
    target = corpus_dir / US_ISSUE
    text = target.read_text(encoding="utf-8") + (
        "\n## Preconditions\n\n- A registered customer account exists and is not locked.\n"
    )
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(US_ISSUE in f.file and "more than one optional field extension" in f.rule for f in findings), findings


# --- PAIR_MISMATCH on the AC sets `ac_grammar` parses ---------------------------------------------


def test_pair_with_a_different_ac_state_fails(corpus_dir: Path) -> None:
    _mutate(corpus_dir, US_ISSUE, "### AC:US-001-02 (v1.0.0 - active)", "### AC:US-001-02 (v1.0.0 - in_review)")

    findings = findings_for(corpus_dir)
    match = [
        f
        for f in findings
        if US_ISSUE in f.file and f.rule == "PAIR_MISMATCH: US-001 declares a different AC set in its two forms"
    ]
    assert match, findings
    assert "['AC:US-001-02 (v1.0.0 - active)']" in match[0].hint, match[0].hint
    assert "['AC:US-001-02 (v1.0.0 - in_review)']" in match[0].hint, match[0].hint


def test_pair_compares_parsed_criteria_not_their_text(corpus_dir: Path) -> None:
    # `v1.1` normalises to `v1.1.0`: both forms parse to the same AC set, so the non-canonical
    # spelling is the only finding.
    _mutate(corpus_dir, US_ISSUE, "### AC:US-001-03 (v1.1.0 - planned)", "### AC:US-001-03 (v1.1 - planned)")

    assert [f.rule for f in findings_for(corpus_dir)] == [
        "NON_CANONICAL_FORM: normalize rewrites this line (version_form)"
    ]


def test_pair_without_a_criterion_ac_grammar_drops_fails(corpus_dir: Path) -> None:
    # A criterion `ac_grammar` cannot read leaves its form's AC set, as the pipeline drops it.
    _mutate(
        corpus_dir,
        US_ISSUE,
        "### AC:US-001-04 (v1.0.0 - deprecated - removal planned v2.0.0)",
        "### AC:US-001-04 (v1.0.0 - deprecated)",
    )

    findings = findings_for(corpus_dir)
    assert any(
        US_ISSUE in f.file
        and f.rule.startswith("MALFORMED_AC: US-001-04: ")
        and "removal_planned is required when state is 'deprecated'" in f.rule
        for f in findings
    ), findings
    assert any(
        US_ISSUE in f.file and f.rule == "PAIR_MISMATCH: US-001 declares a different AC set in its two forms"
        for f in findings
    ), findings


def test_issue_body_sub_heading_that_is_no_criterion_fails(corpus_dir: Path) -> None:
    _mutate(corpus_dir, US_ISSUE, "### AC:US-001-02 (v1.0.0 - active)", "### US-001-02 (v1.0.0 - active)")

    findings = findings_for(corpus_dir)
    assert any(
        US_ISSUE in f.file
        and f.line == 29
        and f.rule == "sub-heading '### US-001-02 (v1.0.0 - active)' is not an 'AC:' criterion header"
        for f in findings
    ), findings


@pytest.mark.parametrize("heading", ["### AC:US-001-05 (v1.0.0 - active", "### AC:US-001-05 v1.0.0 - active"])
def test_issue_only_criterion_the_frame_cannot_open_fails(corpus_dir: Path, heading: str) -> None:
    # The frame opens a criterion only at an `AC:` line with its `(...)`: this heading is no criterion,
    # so `ac_grammar` raises nothing, and with no `.feature` twin no PAIR_MISMATCH reports it either.
    anchor = "### AC:US-001-04 (v1.0.0 - deprecated - removal planned v2.0.0)"
    _mutate(corpus_dir, US_ISSUE, anchor, f"{heading}\n\n- The outcome holds.\n\n{anchor}")

    findings = findings_for(corpus_dir)
    assert [(f.line, f.rule) for f in findings if US_ISSUE in f.file] == [
        (37, f"MALFORMED_AC: sub-heading '{heading}' is no criterion header the pipeline reads")
    ], findings


def test_ac_owned_by_another_entity_fails(corpus_dir: Path) -> None:
    # `ac_grammar` reads a well-formed id of any owner; ownership is the checker's to compare.
    for path in (US_FEATURE, US_ISSUE):
        _mutate(corpus_dir, path, "AC:US-001-02 (v1.0.0 - active)", "AC:US-002-02 (v1.0.0 - active)")

    findings = findings_for(corpus_dir)
    assert any(
        US_FEATURE in f.file and f.line == 16 and f.rule == "AC id 'US-002-02' does not belong to entity 'US-001'"
        for f in findings
    ), findings


# --- feature_dependencies: the four rules a declared edge must satisfy --------------------
#
# These are the first checks the canon can make on a dependency at all: a free-form
# `external_dependencies` name resolves to nothing, while a `FEAT-` id can be resolved,
# surface-typed and lifecycle-checked. One negative case each, on FEAT-003's PageObject form.

FEAT3_PO_DEPS = " * feature_dependencies:  FEAT-002\n"


def _repoint_feat3_po(corpus_dir: Path, value: str) -> None:
    target = corpus_dir / FEAT3_PAGEOBJECT
    target.write_text(
        target.read_text(encoding="utf-8").replace(FEAT3_PO_DEPS, f" * feature_dependencies:  {value}\n"),
        encoding="utf-8",
    )


def test_feature_dependency_unknown_target_fails(corpus_dir: Path) -> None:
    _repoint_feat3_po(corpus_dir, "FEAT-404")

    findings = findings_for(corpus_dir)
    assert any(
        FEAT3_PAGEOBJECT in f.file and "feature_dependencies target 'FEAT-404' has no matching entity" in f.rule
        for f in findings
    ), findings


def test_feature_dependency_self_reference_fails(corpus_dir: Path) -> None:
    _repoint_feat3_po(corpus_dir, "FEAT-003")

    findings = findings_for(corpus_dir)
    assert any(
        FEAT3_PAGEOBJECT in f.file
        and "feature_dependencies target 'FEAT-003' is the declaring Feature itself" in f.rule
        for f in findings
    ), findings
    # The self-reference is reported on its own — not also as a surface-type failure.
    assert not any("is not an 'API' Feature" in f.rule for f in findings), findings


def test_feature_dependency_ui_target_fails(corpus_dir: Path) -> None:
    # Retyping FEAT-002 also drops it to two expected forms, so a PAIR_MISMATCH rides along.
    target = corpus_dir / API_FEAT_ISSUE
    target.write_text(
        target.read_text(encoding="utf-8").replace("## Surface Type\n\nAPI\n", "## Surface Type\n\nUI\n"),
        encoding="utf-8",
    )

    findings = findings_for(corpus_dir)
    assert any(
        FEAT3_PAGEOBJECT in f.file
        and "feature_dependencies target 'FEAT-002' is not an 'API' Feature" in f.rule
        and "surface type: UI" in f.rule
        for f in findings
    ), findings


def test_feature_dependency_deprecated_target_fails(corpus_dir: Path) -> None:
    # A Feature's deprecation is derived, so what marks a retiring surface in its authored
    # form is the deprecation metadata it does carry.
    target = corpus_dir / API_FEAT_ISSUE
    target.write_text(
        target.read_text(encoding="utf-8") + "\n## Deprecation Reason\n\nReplaced by the credential-risk service.\n",
        encoding="utf-8",
    )

    findings = findings_for(corpus_dir)
    assert any(
        FEAT3_PAGEOBJECT in f.file and "feature_dependencies target 'FEAT-002' is being retired" in f.rule
        for f in findings
    ), findings


# --- feature_dependencies: where it may and may not be authored ---------------------------


def test_feature_dependencies_is_optional(corpus_dir: Path) -> None:
    # Omitted when the Feature calls nothing: drop it from both FEAT-003 forms.
    po = corpus_dir / FEAT3_PAGEOBJECT
    po.write_text(po.read_text(encoding="utf-8").replace(FEAT3_PO_DEPS, ""), encoding="utf-8")
    issue = corpus_dir / FEAT3_ISSUE
    text = issue.read_text(encoding="utf-8")
    issue.write_text(text[: text.index("\n## Feature Dependencies\n")] + "\n", encoding="utf-8")

    assert findings_for(corpus_dir) == []


@pytest.mark.parametrize("path", [FEAT3_PAGEOBJECT, FEAT3_ISSUE])
def test_feature_dependencies_none_value_fails(corpus_dir: Path, path: str) -> None:
    target = corpus_dir / path
    text = target.read_text(encoding="utf-8")
    if path == FEAT3_PAGEOBJECT:
        text = text.replace(FEAT3_PO_DEPS, " * feature_dependencies:  none\n")
    else:
        text = text.replace("## Feature Dependencies\n\nFEAT-002\n", "## Feature Dependencies\n\nnone\n")
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    match = [f for f in findings if path in f.file and "feature_dependencies has no 'none' value" in f.rule]
    assert match, findings
    assert "omit the field" in match[0].hint, match[0].hint


def test_func_feature_file_feature_dependencies_key_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC2_FEATURE
    target.write_text(
        target.read_text(encoding="utf-8").replace(
            "# func_type: field_validation\n", "# func_type: field_validation\n# feature_dependencies: FEAT-002\n"
        ),
        encoding="utf-8",
    )

    findings = findings_for(corpus_dir)
    match = [
        f
        for f in findings
        if FUNC2_FEATURE in f.file and "Functionality header carries a 'feature_dependencies:' field" in f.rule
    ]
    assert match, findings
    assert "parent Feature" in match[0].hint, match[0].hint


def test_func_feature_dependencies_heading_fails(corpus_dir: Path) -> None:
    target = corpus_dir / FUNC2_ISSUE
    target.write_text(target.read_text(encoding="utf-8") + "\n## Feature Dependencies\n\nFEAT-002\n", encoding="utf-8")

    findings = findings_for(corpus_dir)
    match = [
        f
        for f in findings
        if FUNC2_ISSUE in f.file and "'## Feature Dependencies' has no place in the FUNC issue-body layout" in f.rule
    ]
    assert match, findings
    assert "parent Feature" in match[0].hint, match[0].hint


def test_us_feature_dependencies_heading_fails(corpus_dir: Path) -> None:
    target = corpus_dir / US_ISSUE
    target.write_text(target.read_text(encoding="utf-8") + "\n## Feature Dependencies\n\nFEAT-002\n", encoding="utf-8")

    findings = findings_for(corpus_dir)
    match = [
        f
        for f in findings
        if US_ISSUE in f.file and "'## Feature Dependencies' has no place in the US issue-body layout" in f.rule
    ]
    assert match, findings
    assert "declared by the Feature" in match[0].hint, match[0].hint


def test_us_feature_file_feature_dependencies_key_fails(corpus_dir: Path) -> None:
    target = corpus_dir / US_FEATURE
    target.write_text(
        target.read_text(encoding="utf-8").replace(
            "# status:          active", "# status:          active\n# feature_dependencies: FEAT-002"
        ),
        encoding="utf-8",
    )

    findings = findings_for(corpus_dir)
    match = [
        f
        for f in findings
        if US_FEATURE in f.file and "User Story header carries a 'feature_dependencies:' field" in f.rule
    ]
    assert match, findings
    assert "declared by the Feature" in match[0].hint, match[0].hint


def test_cross_reference_feature_dependencies_field_fails(corpus_dir: Path) -> None:
    xref = "pageobject/RegistrationConsentPage.ts"
    (corpus_dir / xref).write_text(
        "/* =============================================================================\n"
        " * LIVING DOC — FEAT-003 · Registration Page  [cross-reference]\n"
        " * =============================================================================\n"
        " * parent-feat:          FEAT-003\n"
        " * route:                /register\n"
        " * owners:               Identity Team\n"
        " * purpose:              The consent step of account registration.\n"
        " * feature_dependencies: FEAT-002\n"
        " * page-object:          RegistrationConsentPage.ts\n"
        " * ============================================================================= */\n",
        encoding="utf-8",
    )

    findings = findings_for(corpus_dir)
    match = [
        f
        for f in findings
        if xref in f.file and "cross-reference header carries a 'feature_dependencies:' field" in f.rule
    ]
    assert match, findings
    assert "primary Feature file" in match[0].hint, match[0].hint


def test_api_feature_with_two_forms_fails(corpus_dir: Path) -> None:
    # The Part 3b rule, enforced: an API contract anchor carries no living-doc header yet, so
    # a second authored form of an API Feature cannot exist.
    target = corpus_dir / PAGEOBJECT
    text = target.read_text(encoding="utf-8").replace("FEAT-001 · Login Page", "FEAT-002 · Breached Password Check")
    (corpus_dir / "pageobject" / "BreachedPasswordCheckPage.ts").write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any("FEAT-002 must have exactly 1 authored form(s) (found 2)" in f.rule for f in findings), findings


def test_retired_project_profile_key_fails(corpus_dir: Path) -> None:
    target = corpus_dir / "project-profile" / ".project-profile.yaml"
    text = target.read_text(encoding="utf-8") + "\npageobject_statuses: [candidate, instrumented]\n"
    target.write_text(text, encoding="utf-8")

    findings = findings_for(corpus_dir)
    assert any(".project-profile.yaml" in f.file and "is retired" in f.rule for f in findings), findings


# --- indentation: the corpus uses the template levels only --------------------------------
#
# The check is stricter than the canon: the flat layout stays valid for authors, but the corpus
# shows only the canonical levels (authoring-formats.md#indentation).

US_HEADER = """\
# =============================================================================
# LIVING DOC — US-001 · Customer Login
# =============================================================================
# status:          active
# business_value:
#   - Registered customers can reach their account area, so returning users
#     convert without friction.
#
# acceptance_criteria:
#
#   AC:US-001-01 (v1.0.0 - active)
#     - A customer who submits valid credentials lands on the account dashboard.
#     preconditions:
#       - A registered customer account exists and is not locked.
#
#   AC:US-001-02 (v1.0.0 - active)
#     - An inline error is shown when the customer submits invalid credentials,
#       without leaving the login screen.
# =============================================================================
"""


def test_feature_header_template_levels_pass() -> None:
    raw = US_HEADER.splitlines()
    corpus = Corpus()
    check_feature_levels(_decomment_block(raw, FEATURE_STRIP_RE, FEATURE_STOP_RE), raw, corpus, US_FEATURE)
    assert corpus.findings == []


def _mutate(corpus_dir: Path, path: str, old: str, new: str) -> None:
    target = corpus_dir / path
    text = target.read_text(encoding="utf-8")
    assert old in text, old
    target.write_text(text.replace(old, new), encoding="utf-8")


def test_criterion_item_at_3_fails(corpus_dir: Path) -> None:
    _mutate(corpus_dir, US_FEATURE, "#     - A customer who submits valid", "#    - A customer who submits valid")

    findings = findings_for(corpus_dir)
    assert any(US_FEATURE in f.file and f.rule == "criterion item at indent 3, expected 4" for f in findings), findings


def test_flat_layout_sub_key_items_fail(corpus_dir: Path) -> None:
    # Valid for an author, read by line order - but not the corpus's canonical form.
    _mutate(corpus_dir, US_FEATURE, "#       - A registered customer account", "#     - A registered customer account")

    findings = findings_for(corpus_dir)
    assert any(US_FEATURE in f.file and f.rule == "sub-key item at indent 4, expected 6" for f in findings), findings


def test_tab_in_indent_fails(corpus_dir: Path) -> None:
    _mutate(corpus_dir, US_FEATURE, "#     - A customer who submits valid", "#   \t- A customer who submits valid")

    findings = findings_for(corpus_dir)
    assert any(US_FEATURE in f.file and f.rule == "tab or no-break space in an indent" for f in findings), findings


def test_nested_item_under_id_list_heading_fails(corpus_dir: Path) -> None:
    _mutate(
        corpus_dir,
        FEAT_ISSUE,
        "## Functionalities\n\nFUNC-001, FUNC-002\n",
        "## Functionalities\n\n- FUNC-001\n  - FUNC-002\n",
    )

    findings = findings_for(corpus_dir)
    assert any(
        FEAT_ISSUE in f.file and f.rule == "nested item under '## Functionalities', expected 0" for f in findings
    ), findings


def test_pageobject_wrapped_line_at_key_indent_fails(corpus_dir: Path) -> None:
    _mutate(
        corpus_dir,
        PAGEOBJECT,
        " *                        documented from the interface spec",
        " * documented from the interface spec",
    )

    findings = findings_for(corpus_dir)
    assert any(
        PAGEOBJECT in f.file and f.rule == "wrapped line at indent 0, expected deeper than its key at 0"
        for f in findings
    ), findings


# --- the authoring guide's pairs and the error-code page, against living-doc-utilities --------
# No test fetches `normalisation_cases.yaml`: each injects cases built from the real guide, one per
# pair, its `input` and `expected` the pair's blocks, its format and entity type the ones the block's
# own text shows. `normalize` still runs for real, so the pristine test proves each pair offline.

_GUIDE_PAIR_RE = re.compile(
    r"^\*\*`(?P<id>[^`]+)`\*\*:.*?^```text before\n(?P<before>.*?)\n```$"
    r".*?^```text after\n(?P<after>.*?)\n```$",
    re.M | re.S,
)
_ENTITY_TYPES = {"US": "DocumentedUserStory", "FEAT": "DocumentedFeature", "FUNC": "DocumentedFunctionality"}


def _cases_like(guide_text: str) -> str:
    cases = []
    for m in _GUIDE_PAIR_RE.finditer(guide_text):
        before = m.group("before")
        fmt = (
            "page_object"
            if before.startswith("/*")
            else "scenario_file"
            if before.startswith("# AC:")
            else "feature_header"
        )
        prefix = re.search(r"\b(US|FEAT|FUNC)-\d", before)
        assert prefix is not None
        cases.append(
            {
                "id": m.group("id"),
                "rule": "test",
                "format": fmt,
                "entity_type": _ENTITY_TYPES[prefix.group(1)],
                "input": before + "\n",
                "expected": m.group("after") + "\n",
                "note": "built from the guide",
            }
        )
    return yaml.safe_dump(cases, allow_unicode=True, sort_keys=False)


@functools.cache
def real_guide_cases() -> str:
    # Built on first use, not at import: a guide this cannot read fails the guide tests only.
    return _cases_like(REAL_GUIDE.read_text(encoding="utf-8"))


@pytest.fixture
def guide_copy(tmp_path: Path) -> Path:
    dest = tmp_path / AUTHORING_GUIDE
    dest.parent.mkdir(parents=True)
    shutil.copyfile(REAL_GUIDE, dest)
    return dest


def guide_findings(guide: Path, root: Path, installed: str = UTILITIES_VERSION, cases: str | None = None) -> list:
    text = real_guide_cases() if cases is None else cases
    return check_authoring_guide(guide, root, installed, fetcher=lambda url: text)


def test_guide_pairs_match_their_cases() -> None:
    fetched: list[str] = []

    def fetcher(url: str) -> str:
        fetched.append(url)
        return real_guide_cases()

    assert check_authoring_guide(REAL_GUIDE, REPO_ROOT, UTILITIES_VERSION, fetcher) == []
    assert fetched == [CASES_URL.format(version=UTILITIES_VERSION)]
    assert fetched[0].startswith("https://raw.githubusercontent.com/AbsaOSS/living-doc-utilities/v")


def test_guide_pair_that_differs_from_its_case_fails(guide_copy: Path, tmp_path: Path) -> None:
    _mutate(
        guide_copy.parent,
        guide_copy.name,
        "#   - Password strength is checked client-side for immediate feedback.",
        "#   - Password strength is checked on the server.",
    )

    findings = guide_findings(guide_copy, tmp_path)
    assert any(
        f.file == AUTHORING_GUIDE
        and f.rule
        == "pair 'rule1_bullet_marker_star_rationale_feature_header': the after block is not the case's expected"
        for f in findings
    ), findings


def test_guide_pair_the_normaliser_does_not_produce_fails(guide_copy: Path, tmp_path: Path) -> None:
    _mutate(
        guide_copy.parent,
        guide_copy.name,
        "#   - Password strength is checked client-side for immediate feedback.",
        "#   * Password strength is checked client-side for immediate feedback.",
    )
    cases = _cases_like(guide_copy.read_text(encoding="utf-8"))  # the case agrees, the normaliser not

    findings = guide_findings(guide_copy, tmp_path, cases=cases)
    assert [f.rule for f in findings] == [
        "pair 'rule1_bullet_marker_star_rationale_feature_header': normalize does not turn the "
        "before block into the after block"
    ], findings


def test_guide_unknown_case_id_fails(guide_copy: Path, tmp_path: Path) -> None:
    _mutate(
        guide_copy.parent,
        guide_copy.name,
        "**`rule4_version_form_bare_numeric_feature_header`**:",
        "**`rule4_version_form_renamed_feature_header`**:",
    )

    findings = guide_findings(guide_copy, tmp_path)
    assert any(
        f.file == AUTHORING_GUIDE
        and f.rule
        == "case 'rule4_version_form_renamed_feature_header'"
        f" is not in normalisation_cases.yaml at v{UTILITIES_VERSION}"
        for f in findings
    ), findings


def test_guide_version_other_than_the_installed_one_fails() -> None:
    fetched: list[str] = []

    def fetcher(url: str) -> str:
        fetched.append(url)
        return real_guide_cases()

    findings = check_authoring_guide(REAL_GUIDE, REPO_ROOT, "99.0.0", fetcher)
    assert fetched == [CASES_URL.format(version="99.0.0")]
    rules = [f.rule for f in findings]
    assert any(
        r.startswith("the link to normalisation_cases.yaml is at ") and r.endswith(", not v99.0.0") for r in rules
    ), findings
    assert any(r.startswith("the page names the cases at `v") and r.endswith("`, not `v99.0.0`") for r in rules), (
        findings
    )


def test_guide_fetch_failure_is_a_finding(guide_copy: Path, tmp_path: Path) -> None:
    def fetcher(url: str) -> str:
        raise OSError("no network")

    findings = check_authoring_guide(guide_copy, tmp_path, UTILITIES_VERSION, fetcher)
    assert any(
        f.file == AUTHORING_GUIDE
        and f.rule.startswith(f"cannot fetch normalisation_cases.yaml at v{UTILITIES_VERSION}")
        for f in findings
    ), findings


def test_guide_block_without_its_id_line_fails(guide_copy: Path, tmp_path: Path) -> None:
    _mutate(
        guide_copy.parent,
        guide_copy.name,
        "**`rule3_state_casing_status_key_feature_header`**: `In Review` becomes `in_review`.\n",
        "",
    )

    findings = guide_findings(guide_copy, tmp_path)
    assert any(
        f.file == AUTHORING_GUIDE and f.rule == "a ```text before block without its case id line" for f in findings
    ), findings


def test_guide_id_line_without_both_blocks_fails(guide_copy: Path, tmp_path: Path) -> None:
    text = guide_copy.read_text(encoding="utf-8")
    start = text.index("**`rule5b_title_id_separator_colon_page_object`**:")
    after = text.index("```text after", start)
    guide_copy.write_text(text[:after] + text[text.index("```\n", after) + 4 :], encoding="utf-8")

    rules = [f.rule for f in guide_findings(guide_copy, tmp_path)]
    assert "case 'rule5b_title_id_separator_colon_page_object' has no ```text after block" in rules, rules
    assert "15 pairs found for 16 case id lines" in rules, rules


def test_guide_after_block_before_its_before_block_fails(guide_copy: Path, tmp_path: Path) -> None:
    text = guide_copy.read_text(encoding="utf-8")
    start = text.index("**`rule5b_title_id_separator_colon_page_object`**:")
    before = text.index("```text before", start)
    after = text.index("```text after", start)
    end = text.index("```\n", after) + 4
    guide_copy.write_text(
        text[:before] + text[after:end] + "\n" + text[before:after].rstrip("\n") + "\n" + text[end:], encoding="utf-8"
    )

    rules = [f.rule for f in guide_findings(guide_copy, tmp_path)]
    assert "a ```text after block before its ```text before block" in rules, rules


@pytest.fixture
def errors_copy(tmp_path: Path) -> Path:
    dest = tmp_path / ERRORS_PAGE
    dest.parent.mkdir(parents=True)
    shutil.copyfile(REAL_ERRORS_PAGE, dest)
    return dest


def _errors_row(page: Path, code: str) -> str:
    return next(line for line in page.read_text(encoding="utf-8").splitlines() if line.startswith(f"| `{code}` |"))


def test_second_row_for_a_code_fails(errors_copy: Path, tmp_path: Path) -> None:
    row = _errors_row(errors_copy, "FIELD_LOSS")
    _mutate(errors_copy.parent, errors_copy.name, row + "\n", row + "\n" + row + "\n")

    findings = check_error_codes(errors_copy, tmp_path, ALL_CODES)
    assert [(f.file, f.rule) for f in findings] == [(ERRORS_PAGE, "code FIELD_LOSS has a second row under § Codes")], (
        findings
    )
    assert findings[0].line == _line_of(errors_copy, row, occurrence=2)


def test_row_whose_first_column_is_no_code_fails(errors_copy: Path, tmp_path: Path) -> None:
    row = _errors_row(errors_copy, "FIELD_LOSS")
    extra = row.replace("`FIELD_LOSS`", "`field-loss-detail`")
    _mutate(errors_copy.parent, errors_copy.name, row + "\n", row + "\n" + extra + "\n")

    findings = check_error_codes(errors_copy, tmp_path, ALL_CODES)
    assert [(f.file, f.rule) for f in findings] == [
        (ERRORS_PAGE, "a row under § Codes whose first column is not one code alone in backticks")
    ], findings
    assert findings[0].line == _line_of(errors_copy, extra)


def test_row_with_an_empty_first_column_fails(errors_copy: Path, tmp_path: Path) -> None:
    row = _errors_row(errors_copy, "FIELD_LOSS")
    extra = row.replace("`FIELD_LOSS`", "")
    _mutate(errors_copy.parent, errors_copy.name, row + "\n", row + "\n" + extra + "\n")

    findings = check_error_codes(errors_copy, tmp_path, ALL_CODES)
    assert [(f.file, f.line, f.rule) for f in findings] == [
        (
            ERRORS_PAGE,
            _line_of(errors_copy, extra),
            "a row under § Codes whose first column is not one code alone in backticks",
        )
    ], findings


def _line_of(page: Path, line: str, occurrence: int = 1) -> int:
    numbers = [n for n, text in enumerate(page.read_text(encoding="utf-8").splitlines(), 1) if text == line]
    return numbers[occurrence - 1]


def test_error_codes_match_the_registry() -> None:
    assert check_error_codes(REAL_ERRORS_PAGE, REPO_ROOT, ALL_CODES) == []


def test_code_missing_from_the_errors_page_fails() -> None:
    findings = check_error_codes(REAL_ERRORS_PAGE, REPO_ROOT, [*ALL_CODES, "NEW_REGISTRY_CODE"])
    assert [(f.file, f.rule) for f in findings] == [
        (ERRORS_PAGE, "code NEW_REGISTRY_CODE of ALL_CODES has no row under § Codes")
    ], findings


def test_extra_code_on_the_errors_page_fails() -> None:
    findings = check_error_codes(REAL_ERRORS_PAGE, REPO_ROOT, [code for code in ALL_CODES if code != "FIELD_LOSS"])
    assert [(f.file, f.rule) for f in findings] == [
        (ERRORS_PAGE, "code FIELD_LOSS under § Codes is not in ALL_CODES")
    ], findings
    assert (
        findings[0].line is not None
        and "`FIELD_LOSS`" in (REAL_ERRORS_PAGE.read_text(encoding="utf-8").splitlines()[findings[0].line - 1])
    )


def test_main_runs_the_guide_and_code_checks_after_the_corpus(capsys: pytest.CaptureFixture[str]) -> None:
    def fetcher(url: str) -> str:
        raise OSError("no network")

    assert main([], fetcher=fetcher) == 1
    out = capsys.readouterr().out
    assert "docs/examples corpus: OK" in out
    assert f"{AUTHORING_GUIDE}: 1 violation(s)" in out and "cannot fetch" in out
    assert f"{ERRORS_PAGE}: OK" in out
