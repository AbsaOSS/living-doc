#!/usr/bin/env python3
"""
manifest_diff.py — diff .copilot/bdd/manifest.json against PageObject files on disk.

Usage:
    python manifest_diff.py [--manifest PATH] [--root PROJECT_ROOT] [--profile PATH]

Checks:
  1. Manifest entries and pageobjects_without_route paths that do not exist on disk  (stale manifest)
  2. PageObject files in the folders those paths name, and in the profile's paths.pageobjects,
     not referenced in the manifest  (undocumented POs)
  3. None of those folders exists  (the PageObjects moved, or the project starts anew: ask the user)

Defaults:
  --manifest   .copilot/bdd/manifest.json
  --root       . (current working directory)
  --profile    .project-profile.yaml next to the manifest

Exit code: 0 if manifest and disk are in sync, 1 if drift is detected, 2 if the Project Profile cannot be read
(PyYAML is missing, or the file is not valid YAML or UTF-8): that is not drift, so the manifest is left alone.

Glossary reference: skills/living-doc-shared/references/living-doc-glossary.md
"""

import argparse
import fnmatch
import json
import os
import sys
from pathlib import Path

# Filename patterns that identify PageObject classes
PO_PATTERNS = [
    "*Page.py",
    "*Page.ts",
    "*Page.tsx",
    "*Page.java",
    "*Page.scala",
    "*PageObject.py",
    "*PageObject.ts",
]
SKIP_DIRECTORIES = {"node_modules", ".venv", "__pycache__", ".git", "target", "dist", "build"}


def load_manifest(path: Path) -> tuple[list[dict], set[str]]:
    if not path.exists():
        print(f"Error: manifest not found at {path}")
        print("  → Run a scan via @living-doc-bdd-copilot to generate the manifest.")
        sys.exit(1)
    with path.open(encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        print(f"Error: manifest must be a JSON object. Found: {type(data).__name__}")
        sys.exit(1)
    routes = data.get("routes")
    if not isinstance(routes, list):
        print(f"Error: manifest.routes must be a JSON array. Found: {type(routes).__name__}")
        sys.exit(1)
    pageobjects_without_route = data.get("pageobjects_without_route", [])
    if not isinstance(pageobjects_without_route, list) or not all(
        isinstance(po_path, str) for po_path in pageobjects_without_route
    ):
        print("Error: manifest.pageobjects_without_route must be an array of path strings.")
        sys.exit(1)
    return routes, set(pageobjects_without_route)


def load_profile_pageobjects(profile_path: Path) -> str | None:
    """Return the Project Profile's paths.pageobjects, or None without a profile or without that path."""
    if not profile_path.exists():
        return None
    try:
        import yaml  # noqa: PLC0415 — only a project with a profile needs PyYAML here
    except ImportError:
        print(f"Error: reading {profile_path.name} needs PyYAML. Run: pip install pyyaml")
        sys.exit(2)

    try:
        profile = yaml.safe_load(profile_path.read_text(encoding="utf-8")) or {}
    except (UnicodeDecodeError, OSError) as error:
        print(f"Error: {profile_path.name} cannot be read: {error}")
        sys.exit(2)
    except yaml.YAMLError as error:
        # Exit 1 means drift: an unreadable profile gets its own code, so the agent does not re-scan for it.
        print(f"Error: {profile_path.name} is not valid YAML: {str(error).splitlines()[0] if str(error) else error}")
        sys.exit(2)
    paths = profile.get("paths") if isinstance(profile, dict) else None
    pageobjects = paths.get("pageobjects") if isinstance(paths, dict) else None
    return pageobjects if isinstance(pageobjects, str) and pageobjects else None


def pageobject_folders(root: Path, manifest_paths: set[str] | None = None, folders: tuple[str, ...] = ()) -> set[Path]:
    """Return the folders to search: those holding the given manifest paths, plus the given folders.

    PageObjects may sit in several folders (pages, components, one per feature). Only these folders are
    searched, not the whole project, so an application's own ``*Page.tsx`` components are not taken for
    PageObjects. With no paths and no folders, root is searched.
    """
    if not manifest_paths and not folders:
        return {root}
    # A path outside the root (an absolute one) is only checked for existence: there is nothing here to search.
    parents = [Path(os.path.normpath(root / po_path)).parent for po_path in manifest_paths or set()]
    candidates = parents + [Path(os.path.normpath(root / folder)) for folder in folders]
    return {candidate for candidate in candidates if candidate.is_relative_to(root)}


def find_pageobject_files(
    root: Path, manifest_paths: set[str] | None = None, folders: tuple[str, ...] = ()
) -> set[str]:
    """Return relative paths of the PageObject files in the folders ``pageobject_folders`` names."""
    found: set[str] = set()
    for pageobject_root in pageobject_folders(root, manifest_paths, folders):
        if not pageobject_root.exists():
            continue
        for directory, subdirectories, filenames in os.walk(pageobject_root):
            subdirectories[:] = [name for name in subdirectories if name not in SKIP_DIRECTORIES]
            for filename in filenames:
                if not any(fnmatch.fnmatchcase(filename, pattern) for pattern in PO_PATTERNS):
                    continue
                pageobject_path = Path(directory) / filename
                # Manifest paths always use "/"; str() yields backslashes on Windows.
                found.add(pageobject_path.relative_to(root).as_posix())
    return found


def main() -> None:
    # An agent captures this output through a pipe, which on Windows uses the legacy code page;
    # without this the report's non-ASCII markers raise UnicodeEncodeError and exit 1.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(
        description="Diff .copilot/bdd/manifest.json against PageObject files on disk."
    )
    parser.add_argument(
        "--manifest",
        default=".copilot/bdd/manifest.json",
        help="Path to manifest.json (default: .copilot/bdd/manifest.json)",
    )
    parser.add_argument(
        "--root",
        default=".",
        help="Project root directory (default: current directory)",
    )
    parser.add_argument(
        "--profile",
        help="Project Profile whose paths.pageobjects is searched too (default: .project-profile.yaml next to the manifest)",
    )
    args = parser.parse_args()

    root = Path(args.root).resolve()
    manifest_path = root / args.manifest
    entries, pageobjects_without_route = load_manifest(manifest_path)
    profile_path = root / args.profile if args.profile else manifest_path.parent / ".project-profile.yaml"
    profile_folder = load_profile_pageobjects(profile_path)
    folders = (profile_folder,) if profile_folder else ()

    manifest_paths = {
        e["pageobject_path"]
        for e in entries
        if e.get("pageobject_path")
    }
    declared_paths = manifest_paths | pageobjects_without_route
    disk_pos = find_pageobject_files(root, declared_paths, folders)
    searched = pageobject_folders(root, declared_paths, folders)
    missing_folders = sorted(folder.relative_to(root).as_posix() for folder in searched if not folder.exists())
    no_folder = bool(searched) and len(missing_folders) == len(searched)

    stale = sorted(p for p in manifest_paths if not (root / p).exists())
    stale_unrouted = sorted(po_path for po_path in pageobjects_without_route if not (root / po_path).exists())
    undocumented = sorted(disk_pos - manifest_paths - pageobjects_without_route)

    if not stale and not stale_unrouted and not undocumented and not no_folder:
        print(
            f"✅  manifest.json is in sync — "
            f"{len(entries)} entries, {len(disk_pos)} PageObject file(s) on disk."
        )
        if pageobjects_without_route:
            print("  Declared shared/helper PageObjects without dedicated routes:")
            for po_path in sorted(pageobjects_without_route):
                print(f"  {po_path}")
        return

    if no_folder:
        print(f"{'=' * 60}")
        print("  NO PAGEOBJECT FOLDER FOUND")
        print("  None of the folders the manifest and the profile name exists")
        print(f"{'=' * 60}")
        for folder in missing_folders:
            print(f"  {folder}")
        print("  → Action: ask the user whether the PageObjects moved (set paths.pageobjects in the Project Profile)")
        print("    or the project starts anew; do not drop manifest entries on your own")
        print()

    # Build a lookup from path → entry for richer stale output
    path_to_entry = {e.get("pageobject_path"): e for e in entries if e.get("pageobject_path")}

    if stale:
        print(f"{'=' * 60}")
        print(f"  STALE MANIFEST ENTRIES ({len(stale)})")
        print(f"  Path in manifest but not found on disk")
        print(f"{'=' * 60}")
        for po_path in stale:
            entry = path_to_entry.get(po_path, {})
            print(f"  Feature : {entry.get('feature_id', '(unknown)')}")
            print(f"  URL     : {entry.get('url', '(unknown)')}")
            print(f"  PO path : {po_path}")
            print(f"  → Action: update path in manifest.json, or run RE-SCAN mode")
            print()

    if stale_unrouted:
        print(f"{'=' * 60}")
        print(f"  STALE PAGEOBJECTS WITHOUT ROUTES ({len(stale_unrouted)})")
        print("  Declared helper path not found on disk")
        print(f"{'=' * 60}")
        for po_path in stale_unrouted:
            print(f"  {po_path}")
            print()

    if undocumented:
        print(f"{'=' * 60}")
        print(f"  UNDOCUMENTED PAGE OBJECTS ({len(undocumented)})")
        print(f"  File on disk but not referenced in manifest.json")
        print(f"{'=' * 60}")
        for po_path in undocumented:
            print(f"  {po_path}")
            print(f"  → Action: add an entry to manifest.json, or delete if the file is obsolete")
            print()

    sys.exit(1)


if __name__ == "__main__":
    main()
