#!/usr/bin/env python3
"""
coverage_report.py — AC coverage report: which User Story ACs have linked Gherkin scenarios.

Usage:
    python coverage_report.py <living_doc_dir> <features_dir>

Scans <features_dir> recursively for '@AC:<id>' Cucumber traceability tags on tag lines
above Scenario lines. Loads User Story JSON files from <living_doc_dir> and produces a
coverage table showing which ACs are covered and which are gaps.

Expected User Story JSON structure:
    {
      "id": "US-001",
      "name": "Customer Login",
      "status": "active",
      "acceptance_criteria": [
        {
          "id": "AC:US-001-01",
          "text": "The login screen displays...",
          "state": "active"
        }
      ]
    }

@AC: tag format (written by living-doc-scenario-creator):
    @AC:US-001-01
    Scenario: ...

Only ACs with state active or in_review are included in the coverage check.
planned and deprecated ACs are noted but not counted as gaps.

AC state vocabulary (lowercase with underscores per the Project Profile `ac_states`):
  active | in_review | planned | deprecated

Code recognizes states: "active", "in_review" (lowercase with underscores).

Exit code: 0 if all active/in-review ACs are covered, 1 if gaps exist.

Tag grammar and tag-line-walking are shared with scan_ac_links.py via
skills/living-doc-shared/lib/ac_tag.py so the two tools cannot disagree on what a valid @AC: tag
is — previously this script accepted FEAT and slug-parent tags that scan_ac_links.py
rejected as malformed, so the same tag was "covered" here and "malformed" there.

Glossary reference: skills/living-doc-shared/references/living-doc-glossary.md
"""

import json
import re
import sys
from pathlib import Path

# Resolve the shared library path relative to this script
_lib_path = Path(__file__).parent.parent.parent / "living-doc-shared" / "lib"
sys.path.insert(0, str(_lib_path))

try:
    from ac_tag import canonicalize_ac_id, get_tag_lines_above, iter_ac_tags
except ImportError:
    print(
        f"Error: shared library not found at {_lib_path} — this skill depends on skills/living-doc-shared/.\n"
        "Installed with agd: every skill pack brings the shared pack, and `agd status` lists missing files.\n"
        "Installed with the skills CLI: also install the shared library skill:\n"
        "  npx skills add https://github.com/AbsaOSS/living-doc/tree/master/agentic -g --skill living-doc-shared\n"
        "(or use a full repo clone instead of a single-skill install).",
        file=sys.stderr,
    )
    sys.exit(1)

SCENARIO_LINE = re.compile(r"^\s*(Scenario:|Scenario Outline:)\s*", re.IGNORECASE)

# AC states that count toward coverage: ACTIVE, IN_REVIEW (normalized to lowercase with underscores).
# Planned and Deprecated ACs are skipped (not counted as gaps).
# State normalization: "In Review" → "in_review", "Active" → "active", etc.
ACTIVE_STATES = {"active", "in_review"}


def canonicalize_numeric_id(parent_type: str, num_str: str) -> str:
    """
    Canonicalize a numeric parent ID to zero-padded 3-digit format.
    E.g., US-1-01 → US-001-01, US-10-01 → US-010-01, US-001-01 → US-001-01
    (Feature IDs are always numeric, so this returns a padded version.)
    """
    if num_str.isdigit():
        return f"{parent_type}-{num_str.zfill(3)}"
    return f"{parent_type}-{num_str}"


def get_ac_tags_above(lines: list[str], scenario_index: int) -> list[tuple[str, str | None]]:
    """Every `@AC:` tag above a scenario, as `(canonical_ac_id, value_or_None)`.

    The value is the tag's one `/<param>:<value>` segment, which names the declared variant
    value this scenario covers. `None` is a bare tag: it covers the whole AC — every declared
    value at once, as a data-driven scenario does (living-doc-bdd-schemas.md#ac-variants).
    The parameter name is validated by `scan_ac_links.py`; coverage only needs the value.
    """
    tags: list[tuple[str, str | None]] = []
    for line in get_tag_lines_above(lines, scenario_index):
        for m in iter_ac_tags(line):
            ac_id = canonicalize_ac_id(m.group(1).upper())
            segment = m.group(2) or ""
            value = segment.split(":", 1)[1] if ":" in segment else None
            tags.append((ac_id, value))
    return tags


def collect_covered_ac_ids(features_dir: Path) -> dict[str, dict[str, object]]:
    """Per AC: which files tag it, which declared values they cover, and whether any tag is bare.

    Returns ``{ac_id: {"files": [...], "values": {value, ...}, "whole": bool}}``, where
    ``whole`` is True when at least one scenario carries a bare ``@AC:<id>`` — that one covers
    every declared value, so an AC with variants is `covered` on the strength of it alone.
    """
    covered: dict[str, dict[str, object]] = {}
    for feature_file in sorted(features_dir.rglob("*.feature")):
        lines = feature_file.read_text(encoding="utf-8").splitlines()
        rel = feature_file.relative_to(features_dir).as_posix()
        for i, line in enumerate(lines):
            if not SCENARIO_LINE.match(line):
                continue
            for ac_id, value in get_ac_tags_above(lines, i):
                entry = covered.setdefault(ac_id, {"files": [], "values": set(), "whole": False})
                entry["files"].append(rel)  # type: ignore[union-attr]
                if value is None:
                    entry["whole"] = True
                else:
                    entry["values"].add(value)  # type: ignore[union-attr]
    return covered


def ac_coverage_state(
    declared: list[str], entry: dict[str, object] | None
) -> tuple[str, list[str]]:
    """An AC's coverage state and the values still missing.

    Three states, the coverage matrix's own (living-doc-document-types.md): `covered`,
    `partially_covered`, `not_covered`. Without declared values an AC is binary. With them,
    coverage is counted per value, and a bare tag counts for every one of them.
    """
    if entry is None or not entry["files"]:
        return "not_covered", list(declared)
    if not declared:
        return "covered", []
    if entry["whole"]:
        return "covered", []
    missing = [v for v in declared if v not in entry["values"]]  # type: ignore[operator]
    if not missing:
        return "covered", []
    if len(missing) == len(declared):
        return "not_covered", missing
    return "partially_covered", missing


def load_user_stories(living_doc_dir: Path) -> list[dict]:
    """Load all User Story JSON files from living_doc_dir or living_doc_dir/user-stories/."""
    search_dirs = [living_doc_dir / "user-stories", living_doc_dir]
    stories = []
    for d in search_dirs:
        if d.exists():
            for f in sorted(d.glob("*.json")):
                try:
                    data = json.loads(f.read_text(encoding="utf-8"))
                    # Accept a single US object or a list of US objects
                    if isinstance(data, list):
                        stories.extend(data)
                    elif isinstance(data, dict) and data.get("id", "").startswith("US-"):
                        stories.append(data)
                except (json.JSONDecodeError, OSError) as e:
                    print(f"Warning: could not parse {f}: {e}", file=sys.stderr)
            if stories:
                break  # stop at the first directory that yields results
    return stories


def normalise_ac_id(us_id: str, raw_id: str) -> str:
    """Normalise and canonicalize AC IDs that may be stored as '01' or 'US-001-01' or 'US-1-01' or 'FEAT-1-01'."""
    raw = str(raw_id).strip()
    # Strip 'AC:' prefix if present (case-insensitive); catalog fixtures may store with prefix
    if raw.startswith("AC:") or raw.startswith("ac:"):
        raw = raw[3:]
    raw = raw.upper()
    
    # Full AC ID format: canonicalize it. canonicalize_ac_id() only normalises US|FUNC
    # (the canonical AC-parent grammar) and returns anything else — e.g. a stray
    # FEAT-prefixed catalog entry — unchanged; such an entry can never have a matching
    # Gherkin @AC: tag (same shared grammar there) and will correctly surface as a
    # coverage gap rather than being silently accepted.
    if re.match(r"^(US|FEAT|FUNC)-(?:\d+|[a-z0-9]+(?:-[a-z0-9]+)*)-\d{2}$", raw, re.IGNORECASE):
        return canonicalize_ac_id(raw)
    
    # Stored as just the suffix: '01' → 'US-001-01' (with parent ID canonicalized)
    if re.match(r"^\d{2}$", raw):
        # Extract parent type and ID from us_id, then canonicalize the numeric part
        m = re.match(r"^(US|FEAT|FUNC)-(.+)$", us_id, re.IGNORECASE)
        if m:
            parent_type = m.group(1).upper()
            parent_id = m.group(2)
            canonical_parent = canonicalize_numeric_id(parent_type, parent_id)
            return f"{canonical_parent}-{raw}"
        else:
            # us_id doesn't have the expected format, just use it as-is
            return f"{us_id.upper()}-{raw}"
    
    return raw


def main(living_doc_dir: str, features_dir: str) -> None:
    # An agent captures this output through a pipe, which on Windows uses the legacy code page;
    # without this the report's non-ASCII markers raise UnicodeEncodeError and exit 1.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ld = Path(living_doc_dir)
    fd = Path(features_dir)

    for p, label in [(ld, "living_doc_dir"), (fd, "features_dir")]:
        if not p.exists():
            print(f"Error: {label} not found: {p}")
            sys.exit(1)

    covered = collect_covered_ac_ids(fd)
    stories = load_user_stories(ld)

    if not stories:
        print(f"No User Story JSON files found under {living_doc_dir}")
        sys.exit(1)

    total_active = 0
    total_covered = 0
    total_partial = 0
    total_gaps = 0

    for us in sorted(stories, key=lambda s: s.get("id", "")):
        us_id = us.get("id", "?")
        title = us.get("name") or us.get("title", "?")
        us_status = us.get("status", "active").lower()
        acs = us.get("acceptance_criteria", [])

        if not acs:
            continue

        print(f"\n{'─' * 60}")
        print(f"  {us_id} — {title}  [{us_status}]")
        print(f"{'─' * 60}")

        for ac in acs:
            raw_id = ac.get("id", "?")
            ac_text = (ac.get("text") or ac.get("description", "?"))[:70]
            # Normalize AC state: convert to lowercase and replace spaces with underscores
            # to handle both canonical lowercase and any legacy Title-case values
            ac_state = ac.get("state", "active").lower().replace(" ", "_")

            ac_id = normalise_ac_id(us_id, raw_id)

            if ac_state not in ACTIVE_STATES:
                print(f"  ⏭  {ac_id}  [{ac_state}]  — {ac_text}")
                continue

            total_active += 1
            entry = covered.get(ac_id)
            files = list(entry["files"]) if entry else []
            # The AC's declared variant values, if it declares any — the same list the
            # `- Aspect:` bullet or the named keyword carries.
            declared = [str(v) for v in (ac.get("aspect") or [])]
            state, missing = ac_coverage_state(declared, entry)
            short = ", ".join(dict.fromkeys(files))
            figure = f"  {len(declared) - len(missing)}/{len(declared)}" if declared else ""

            if state == "covered":
                total_covered += 1
                print(f"  ✅ {ac_id}  [{ac_state}]{figure}  — {ac_text}")
                print(f"       ↳ covered by: {short}")
            elif state == "partially_covered":
                total_partial += 1
                total_gaps += 1
                print(f"  ◐  {ac_id}  [{ac_state}]{figure}  — {ac_text}")
                print(f"       ↳ covered by: {short}")
                # Only the missing values are the queue: the covered ones need no scenario.
                print(f"       ↳ PARTIALLY COVERED — add scenarios for: {', '.join(missing)}")
            else:
                total_gaps += 1
                print(f"  ❌ {ac_id}  [{ac_state}]{figure}  — {ac_text}")
                if missing and declared:
                    print(f"       ↳ NOT COVERED — add scenarios for: {', '.join(missing)}")
                else:
                    print(f"       ↳ NOT COVERED — add to scenario generation queue")

    pct = (total_covered * 100 // total_active) if total_active else 0

    print(f"\n{'=' * 60}")
    print(f"  COVERAGE SUMMARY")
    print(f"{'=' * 60}")
    print(f"  ACTIVE / IN_REVIEW ACs : {total_active}")
    print(f"  Covered by scenarios                : {total_covered}  ({pct}%)")
    print(f"  Partially covered (some values)     : {total_partial}")
    print(f"  Gaps (counting partial)             : {total_gaps}")

    sys.exit(0 if total_gaps == 0 else 1)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print("Usage: python coverage_report.py <living_doc_dir> <features_dir>")
        sys.exit(1)
    main(sys.argv[1], sys.argv[2])
