#!/usr/bin/env python3
"""
Quick test to verify validate_artifacts.py's credential-leak regex.

Regression coverage for the bug flagged in PR #9 review: the keyword had to be the
key's exact prefix, so db_password:, aws_secret_access_key:, admin_token: all slipped
through; a YAML list item (- password: hunter2) also escaped the ^\\s* anchor.
"""

import json
import sys
import tempfile
from pathlib import Path

from validate_artifacts import CREDENTIAL_LEAK_RE, _default_schema_dir, _schema_errors, _seed_credential_errors


def _schema(name: str) -> dict:
    return json.loads((_default_schema_dir() / name).read_text(encoding="utf-8"))


def _manifest(route: dict) -> dict:
    base = {
        "url": "/orders",
        "title": "Orders",
        "pageobject_path": "pages/OrdersPage.ts",
        "feature_id": "FEAT-001",
        "navigation_context": "log in, open Orders",
    }
    return {
        "generated": "2026-12-17T00:00:00Z",
        "scan_version": "v1",
        "test_id_attribute": "data-cy",
        "routes": [{**base, **route}],
    }


def _seed(app: dict) -> dict:
    return {
        "app": {"name": "App", "base_url": "https://app.example.com", "auth_entry_path": "/home", **app},
        "credentials_source": ".env",
        "test_id_attribute": "data-cy",
        "business_domains": [{"name": "Auth", "route_prefix": "/login", "feature_id": "FEAT-001"}],
        "user_roles": [{"role": "user", "description": "Test user"}],
    }


EVIDENCE = {"last_scanned": "2026-12-01T00:00:00Z", "elements": [], "coverage_gaps": []}


def _matches(line: str) -> bool:
    return bool(CREDENTIAL_LEAK_RE.match(line))


def test_compound_key_names_now_detected():
    """The keyword no longer has to be the exact key — compound names must be caught."""
    for line in (
        "db_password: hunter2",
        "aws_secret_access_key: AKIAABC123",
        "admin_token: abc123",
    ):
        assert _matches(line), f"expected a credential leak match for: {line!r}"
    print("✓ Compound credential-like key names (db_password, aws_secret_access_key, admin_token) are detected")


def test_yaml_list_item_now_detected():
    """A YAML list item previously escaped the ^\\s* anchor."""
    for line in ("- password: hunter2", "  - client_secret: xyz"):
        assert _matches(line), f"expected a credential leak match for: {line!r}"
    print("✓ YAML list-item credential literals are detected")


def test_plain_key_still_detected():
    """Guard against a regression on the original, already-working case."""
    assert _matches("password: hunter2")
    print("✓ A plain 'password: <literal>' key is still detected")


def test_safe_patterns_still_excluded():
    """env:, ${...}, <...>, ~, null, and empty values must never be flagged."""
    for line in (
        "password: env:MY_VAR",
        "password: ${SECRET}",
        "password: <from-vault>",
        "password: ~",
        "password: null",
        "password:",
        "credentials_source: .env",
    ):
        assert not _matches(line), f"unexpected credential leak match for safe line: {line!r}"
    print("✓ Safe reference patterns (env:, ${...}, <...>, ~, null) are still excluded")


def test_manifest_without_scan_status_stays_valid():
    """A manifest written before scan_status existed is a scanned one: it validates unchanged."""
    schema = _schema("manifest.schema.json")
    assert not _schema_errors(_manifest(EVIDENCE), schema)
    assert _schema_errors(_manifest({}), schema), "a route with neither scan_status nor evidence must fail"
    print("✓ A route without scan_status counts as scanned and needs its scan evidence")


def test_not_scanned_route_needs_no_evidence():
    schema = _schema("manifest.schema.json")
    assert not _schema_errors(_manifest({"scan_status": "not_scanned"}), schema)
    assert _schema_errors(_manifest({"scan_status": "scanned"}), schema)
    print("✓ A not_scanned route needs no scan evidence; a scanned one does")


def test_coverage_gap_needs_a_descriptor():
    schema = _schema("manifest.schema.json")
    gap = {"tag": "button", "suggested_test_id": "missing-button"}
    assert _schema_errors(_manifest({**EVIDENCE, "coverage_gaps": [gap]}), schema)
    assert not _schema_errors(_manifest({**EVIDENCE, "coverage_gaps": [{**gap, "type": "submit"}]}), schema)
    print("✓ A coverage gap needs a descriptor such as its type")


def test_not_scanned_route_needs_no_title_or_pageobject():
    schema = _schema("manifest.schema.json")
    bare = {
        "url": "/reports",
        "scan_status": "not_scanned",
        "feature_id": "FEAT-UNKNOWN",
        "navigation_context": "linked from Orders, not visited",
    }
    document = {**_manifest({}), "routes": [bare]}
    assert not _schema_errors(document, schema), "a listed, unscanned route has no title or PageObject yet"
    scanned = {k: v for k, v in _manifest(EVIDENCE)["routes"][0].items() if k not in ("title", "pageobject_path")}
    assert _schema_errors({**_manifest({}), "routes": [scanned]}, schema), "a scanned route needs both"
    print("✓ A not_scanned route needs no title or pageobject_path; a scanned one does")


def _credential_errors(text: str) -> list[str]:
    with tempfile.TemporaryDirectory() as directory:
        seed = Path(directory) / "seed.yaml"
        seed.write_text(text, encoding="utf-8")
        return _seed_credential_errors(seed)


def test_login_test_ids_name_controls_not_secrets():
    seed = (
        "app:\n"
        "  login_test_ids:\n"
        "    username: input-email\n"
        "    password: input-password\n"
        "\n"
        "    submit: btn-sign-in\n"
        "  client_secret: abc123\n"
        "password: hunter2\n"
    )
    errors = _credential_errors(seed)
    assert [error.split(":")[0] for error in errors] == ["line 7", "line 8"], errors
    leaky = (
        "app:\n"
        "  login_test_ids:\n"
        "    username: alice\n"
        "    password: S3cret!\n"
        "    api_token: abc123\n"
        "    nested:\n"
        "      password: hunter2\n"
    )
    errors = _credential_errors(leaky)
    assert [error.split(":")[0] for error in errors] == ["line 4", "line 5", "line 7"], errors
    print("✓ login_test_ids.password names a test id; credential literals around the block are still flagged")


def test_seed_login_fields():
    schema = _schema("seed.schema.json")
    app = {
        "login_path": "/login",
        "auth_marker_test_ids": ["user-menu"],
        "login_test_ids": {"username": "email", "password": "password", "submit": "sign-in"},
    }
    assert not _schema_errors(_seed(app), schema)
    assert _schema_errors(_seed({"login_test_ids": {"username": "email"}}), schema), "password is required"
    assert _schema_errors(_seed({"auth_marker_test_ids": "user-menu"}), schema), "markers are a list"
    print("✓ seed.yaml takes login_path, login_test_ids (username and password required) and auth_marker_test_ids")


if __name__ == "__main__":
    try:
        test_compound_key_names_now_detected()
        test_yaml_list_item_now_detected()
        test_plain_key_still_detected()
        test_safe_patterns_still_excluded()
        test_manifest_without_scan_status_stays_valid()
        test_not_scanned_route_needs_no_evidence()
        test_coverage_gap_needs_a_descriptor()
        test_seed_login_fields()
        test_not_scanned_route_needs_no_title_or_pageobject()
        test_login_test_ids_name_controls_not_secrets()
        print("\n✓ All tests passed!")
    except AssertionError as e:
        print(f"✗ Test failed: {e}")
        sys.exit(1)
    except Exception as e:
        print(f"✗ Unexpected error: {e}")
        import traceback

        traceback.print_exc()
        sys.exit(1)
