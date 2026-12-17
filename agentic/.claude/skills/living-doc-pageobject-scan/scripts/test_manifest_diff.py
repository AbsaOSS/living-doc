#!/usr/bin/env python3
"""
Quick test to verify manifest_diff.py emits forward-slash relative paths.

Regression coverage for the bug flagged in PR #9 review: str(relative_to(...)) yields
backslash paths on Windows while manifest.json paths always use "/", so the set
difference between disk paths and manifest paths flagged every PageObject as
undocumented on Windows.
"""
__test__ = False  # pytest: ignore this helper script

import contextlib
import io
import json
import sys
import tempfile
from pathlib import Path

from manifest_diff import find_pageobject_files, main


def test_find_pageobject_files_uses_forward_slashes():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "playwright" / "pages").mkdir(parents=True)
        (root / "playwright" / "pages" / "LoginPage.ts").write_text("", encoding="utf-8")
        found = find_pageobject_files(root)
    assert found == {"playwright/pages/LoginPage.ts"}, found
    assert all("\\" not in p for p in found), found
    print("✓ find_pageobject_files() returns forward-slash paths, no backslashes")


def test_main_reports_in_sync_when_paths_match():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "playwright" / "pages").mkdir(parents=True)
        (root / "playwright" / "pages" / "LoginPage.ts").write_text("", encoding="utf-8")
        manifest = {
            "routes": [
                {
                    "url": "/login",
                    "pageobject_path": "playwright/pages/LoginPage.ts",
                    "feature_id": "FEAT-001",
                }
            ]
        }
        (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

        old_argv = sys.argv
        sys.argv = ["manifest_diff.py", "--manifest", "manifest.json", "--root", str(root)]
        try:
            main()  # must not sys.exit(1) — matching paths, no drift
        finally:
            sys.argv = old_argv
    print("✓ main() reports in sync when disk and manifest paths match (Windows-safe)")


def test_main_allows_declared_helper_pageobjects_without_routes():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        pageobjects = root / "playwright" / "pages"
        pageobjects.mkdir(parents=True)
        (pageobjects / "LoginPage.ts").write_text("", encoding="utf-8")
        (pageobjects / "SharedNavigationPage.ts").write_text("", encoding="utf-8")
        manifest = {
            "routes": [{"url": "/login", "pageobject_path": "playwright/pages/LoginPage.ts"}],
            "pageobjects_without_route": ["playwright/pages/SharedNavigationPage.ts"],
        }
        (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

        old_argv = sys.argv
        sys.argv = ["manifest_diff.py", "--manifest", "manifest.json", "--root", str(root)]
        try:
            main()
        finally:
            sys.argv = old_argv
    print("✓ main() accepts declared shared PageObjects without route entries")


def _run_main(root: Path) -> int:
    old_argv = sys.argv
    sys.argv = ["manifest_diff.py", "--manifest", "manifest.json", "--root", str(root)]
    try:
        main()
        return 0
    except SystemExit as exit_:
        return int(exit_.code or 0)
    finally:
        sys.argv = old_argv


def test_main_accepts_helper_outside_routed_directories():
    """A helper that exists is in sync wherever it lives, not only next to a routed PageObject."""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "playwright" / "pages").mkdir(parents=True)
        (root / "playwright" / "components").mkdir(parents=True)
        (root / "playwright" / "pages" / "LoginPage.ts").write_text("", encoding="utf-8")
        (root / "playwright" / "components" / "NavBar.ts").write_text("", encoding="utf-8")
        manifest = {
            "routes": [{"url": "/login", "pageobject_path": "playwright/pages/LoginPage.ts"}],
            "pageobjects_without_route": ["playwright/components/NavBar.ts"],
        }
        (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        assert _run_main(root) == 0, "an existing helper outside the routed directories was reported stale"
    print("✓ main() accepts an existing helper PageObject outside the routed directories")


def test_main_reports_missing_helper_as_stale():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "playwright" / "pages").mkdir(parents=True)
        (root / "playwright" / "pages" / "LoginPage.ts").write_text("", encoding="utf-8")
        manifest = {
            "routes": [{"url": "/login", "pageobject_path": "playwright/pages/LoginPage.ts"}],
            "pageobjects_without_route": ["playwright/components/NavBar.ts"],
        }
        (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        assert _run_main(root) == 1, "a helper missing on disk was not reported"
    print("✓ main() reports a declared helper missing on disk")


def test_main_reports_undocumented_pageobject_in_helper_directory():
    """The search covers the helpers' directories as well as the routed PageObjects' ones."""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "playwright" / "pages").mkdir(parents=True)
        (root / "playwright" / "components").mkdir(parents=True)
        (root / "playwright" / "pages" / "LoginPage.ts").write_text("", encoding="utf-8")
        (root / "playwright" / "components" / "NavBar.ts").write_text("", encoding="utf-8")
        (root / "playwright" / "components" / "MenuPage.ts").write_text("", encoding="utf-8")
        manifest = {
            "routes": [{"url": "/login", "pageobject_path": "playwright/pages/LoginPage.ts"}],
            "pageobjects_without_route": ["playwright/components/NavBar.ts"],
        }
        (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        assert _run_main(root) == 1, "an undocumented PageObject next to a helper was not reported"
    print("✓ main() reports an undocumented PageObject in a helper's directory")


def test_main_skips_pageobject_paths_outside_the_root():
    """An absolute path outside the project root has no directory there to search; it is checked, not walked."""
    with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as elsewhere:
        root = Path(tmp)
        (root / "playwright" / "pages").mkdir(parents=True)
        (root / "playwright" / "pages" / "LoginPage.ts").write_text("", encoding="utf-8")
        shared = Path(elsewhere) / "SharedPage.ts"
        shared.write_text("", encoding="utf-8")
        manifest = {
            "routes": [{"url": "/login", "pageobject_path": "playwright/pages/LoginPage.ts"},
                       {"url": "/shared", "pageobject_path": str(shared)}],
        }
        (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        assert _run_main(root) == 0, "a PageObject path outside the root broke the diff"
    print("✓ main() checks a PageObject path outside the root without searching there")


def _run_main_output(root: Path) -> tuple[int, str]:
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        code = _run_main(root)
    return code, buffer.getvalue()


def test_main_also_searches_the_profile_pageobjects_folder():
    """PageObjects may sit in several folders: the profile's paths.pageobjects is searched besides the manifest's."""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "e2e" / "pages").mkdir(parents=True)
        (root / "e2e" / "objects").mkdir(parents=True)
        (root / "e2e" / "pages" / "LoginPage.ts").write_text("", encoding="utf-8")
        (root / "e2e" / "objects" / "ReportsPage.ts").write_text("", encoding="utf-8")
        (root / ".project-profile.yaml").write_text("paths:\n  pageobjects: e2e/objects\n", encoding="utf-8")
        manifest = {"routes": [{"url": "/login", "pageobject_path": "e2e/pages/LoginPage.ts"}]}
        (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        code, output = _run_main_output(root)
        assert code == 1 and "e2e/objects/ReportsPage.ts" in output, output
    print("✓ main() searches the profile's paths.pageobjects folder besides the manifest's folders")


def test_main_says_when_no_pageobject_folder_exists():
    """When every folder is gone the agent asks the user, instead of reading the empty search as a clean slate."""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        manifest = {"routes": [{"url": "/login", "pageobject_path": "old/pages/LoginPage.ts"}]}
        (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        code, output = _run_main_output(root)
        assert code == 1, output
        assert "NO PAGEOBJECT FOLDER FOUND" in output and "old/pages" in output, output
        assert "ask the user" in output, output
    print("✓ main() reports that no PageObject folder exists and tells the agent to ask the user")


if __name__ == "__main__":
    try:
        test_find_pageobject_files_uses_forward_slashes()
        test_main_reports_in_sync_when_paths_match()
        test_main_allows_declared_helper_pageobjects_without_routes()
        test_main_accepts_helper_outside_routed_directories()
        test_main_reports_missing_helper_as_stale()
        test_main_reports_undocumented_pageobject_in_helper_directory()
        test_main_skips_pageobject_paths_outside_the_root()
        test_main_also_searches_the_profile_pageobjects_folder()
        test_main_says_when_no_pageobject_folder_exists()
        print("\n✓ All tests passed!")
    except AssertionError as e:
        print(f"✗ Test failed: {e}")
        sys.exit(1)
    except Exception as e:
        print(f"✗ Unexpected error: {e}")
        import traceback
        traceback.print_exc()
        sys.exit(1)
