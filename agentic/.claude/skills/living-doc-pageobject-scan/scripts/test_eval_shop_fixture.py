#!/usr/bin/env python3
"""
The Shop eval fixture (agentic/scripts/evals/fixtures/shop/project) is a valid consuming project.

The scan evals that need a live app run against it; a fixture that stopped validating would make
them measure the fixture instead of the skill.
"""

import contextlib
import io
import sys
from pathlib import Path

import manifest_diff
from validate_artifacts import _default_schema_dir, _load_document, _schema_errors, _seed_credential_errors

PROJECT = Path(__file__).resolve().parents[4] / "scripts" / "evals" / "fixtures" / "shop" / "project"
ARTIFACTS = PROJECT / ".copilot" / "bdd"


def _schema(name: str) -> dict:
    return _load_document(_default_schema_dir() / name)


def test_artifacts_match_their_schemas():
    for document, schema in (
        (".project-profile.yaml", "project-profile.schema.json"),
        ("seed.yaml", "seed.schema.json"),
        ("manifest.json", "manifest.schema.json"),
    ):
        errors = _schema_errors(_load_document(ARTIFACTS / document), _schema(schema))
        assert not errors, f"{document}: {errors}"
    assert not _seed_credential_errors(ARTIFACTS / "seed.yaml")
    print("✓ The fixture's profile, seed and manifest match their schemas; the seed holds no credential")


def test_pageobjects_are_in_sync_with_the_manifest():
    old_argv = sys.argv
    sys.argv = ["manifest_diff.py", "--manifest", ".copilot/bdd/manifest.json", "--root", str(PROJECT)]
    output = io.StringIO()
    try:
        with contextlib.redirect_stdout(output):
            manifest_diff.main()
        code = 0
    except SystemExit as exit_:
        code = int(exit_.code or 0)
    finally:
        sys.argv = old_argv
    assert code == 0, output.getvalue()
    print("✓ manifest_diff.py finds the fixture's PageObjects in sync with its manifest")


if __name__ == "__main__":
    try:
        test_artifacts_match_their_schemas()
        test_pageobjects_are_in_sync_with_the_manifest()
        print("\n✓ All tests passed!")
    except AssertionError as e:
        print(f"✗ Test failed: {e}")
        sys.exit(1)
