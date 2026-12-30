#!/usr/bin/env python3
"""
The runner prompt of an eval that runs on a staged Shop project (agentic/scripts/evals/gen_runner_prompts.py).

Such an eval edits the project's PageObject and re-runs a scenario there, so its prompt must allow
that; the prompt of an eval with no project keeps its blanket "do not fix anything".
"""

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

__test__ = False  # pytest: ignore this helper script

GENERATOR = Path(__file__).resolve().parents[4] / "scripts" / "evals" / "gen_runner_prompts.py"
TARGET = "living-doc-pageobject-scan"


def _generate(requires: list[str]) -> str:
    """Runs a copy of the generator in a scratch tree, which holds its workspace, staging and fixture."""
    with tempfile.TemporaryDirectory() as scratch:
        repo = Path(scratch)
        evals = repo / "agentic" / "scripts" / "evals"
        evals.mkdir(parents=True)
        shutil.copy(GENERATOR, evals / GENERATOR.name)
        project = evals / "fixtures" / "shop" / "project"
        project.mkdir(parents=True)
        (project / ".env.playwright.example").write_text("TEST_USERID=shop\n", encoding="utf-8")

        iteration = repo / "agentic-evals-workspace" / "iteration-1"
        run = iteration / TARGET / "eval-1" / "with_skill" / "run-1"
        run.mkdir(parents=True)
        (iteration / TARGET / "eval-1" / "eval_metadata.json").write_text(
            json.dumps({"prompt": "Heal the checkout test.", "requires": requires}), encoding="utf-8"
        )
        subprocess.run(
            [sys.executable, str(evals / GENERATOR.name), str(iteration), str(repo / "baseline")],
            check=True,
            capture_output=True,
            text=True,
        )
        return (run / "prompt.txt").read_text(encoding="utf-8")


def test_a_staged_project_prompt_lets_the_project_be_changed():
    prompt = _generate(["project-fixture", "cli-playwright"])
    assert "do not fix anything" not in prompt, "the opening forbids the fix the eval asks for"
    assert "write no other file:" not in prompt, "step 3 forbids editing the project"
    assert "write no other file outside" in prompt
    assert "agentic-evals-workspace/staging/shop/" in prompt
    assert "READ-ONLY except the one output file above and anything inside" in prompt
    print("✓ A staged Shop project's prompt allows changes inside the project and nowhere else")


def test_a_prompt_without_a_project_keeps_its_blanket_rules():
    prompt = _generate([])
    assert "do not fix anything" in prompt
    assert "write no other file:" in prompt
    assert "READ-ONLY except the one output file above." in prompt
    print("✓ A prompt with no project still forbids fixes and any second file")


if __name__ == "__main__":
    try:
        test_a_staged_project_prompt_lets_the_project_be_changed()
        test_a_prompt_without_a_project_keeps_its_blanket_rules()
        print("\n✓ All tests passed!")
    except AssertionError as e:
        print(f"✗ Test failed: {e}")
        sys.exit(1)
