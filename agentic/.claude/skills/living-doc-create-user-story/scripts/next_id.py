#!/usr/bin/env python3
"""
next_id.py — Wrapper for living_doc_id library (shared)

Forwards CLI invocations to skills/living-doc-shared/lib/living_doc_id.cli_main().

Usage:
    python next_id.py --type US   --catalog catalog.json   → US-005
    python next_id.py --type FEAT --catalog catalog.json   → FEAT-012
    python next_id.py --type FUNC --catalog catalog.json   → FUNC-003
    python next_id.py --type AC   --parent US-007 --catalog catalog.json  → AC:US-007-05
"""

import sys
from pathlib import Path

# Resolve the shared library path relative to this script
lib_path = Path(__file__).parent.parent.parent / "living-doc-shared" / "lib"
sys.path.insert(0, str(lib_path))

try:
    from living_doc_id import cli_main
except ImportError:
    print(
        "Error: shared library not found at "
        f"{lib_path} — this skill depends on skills/living-doc-shared/.\n"
        "Installed with agd: every skill pack brings the shared pack, and `agd status` lists missing files.\n"
        "Installed with the skills CLI: also install the shared library skill:\n"
        "  npx skills add https://github.com/AbsaOSS/living-doc/tree/master/agentic -g --skill living-doc-shared\n"
        "(or use a full repo clone instead of a single-skill install).",
        file=sys.stderr,
    )
    sys.exit(1)

if __name__ == "__main__":
    # An agent captures this output through a pipe, which on Windows uses the legacy code page;
    # without this any non-ASCII character in the report or the user's data raises UnicodeEncodeError.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(cli_main())
