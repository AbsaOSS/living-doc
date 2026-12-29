"""Usage: gen_runner_prompts.py [<iteration-dir>] [<baseline-worktree>]
Defaults: the workspace's iteration-2, and $AGENTIC_BASELINE or /tmp/agentic-baseline.

Writes one prompt.txt for every <eval>/<arm>/run-*/ that has no outputs/answer.md yet, so an arm
reused from an earlier iteration is skipped and each extra run of the measured arm gets its own."""

import json
import os
import pathlib
import shutil
import sys

REPO = pathlib.Path(__file__).resolve().parents[3]
WS = REPO / "agentic-evals-workspace"
IT = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else WS / "iteration-2"
BASE = pathlib.Path(
    sys.argv[2] if len(sys.argv) > 2 else os.environ.get("AGENTIC_BASELINE", "/tmp/agentic-baseline")  # noqa: S108
).resolve()
STAGE = WS / "staging"
# A scan eval that needs a live app runs on its own copy of the Shop fixture's project; the app itself is started
# as agentic/scripts/evals/fixtures/shop/README.md says.
SHOP = REPO / "agentic/scripts/evals/fixtures/shop/project"

STAGED = {
    "evals/files/raw-feature-notes.md": "raw-feature-notes.md",
    "evals/files/broad-functionality.json": "broad-functionality.json",
    "evals/files/incomplete-user-story.json": "incomplete-user-story.json",
    "evals/files/catalog-snapshot.json": "catalog-snapshot.json",
    "evals/files/changed-notification-service.py": "changed-notification-service.py",
    "evals/files/payment-living-doc.md": "payment-living-doc.md",
    "evals/files/dependency-promotion-catalog.json": "dependency-promotion-catalog.json",
}


def skill_file(target, arm):
    # A baseline commit from before the layer moved under agentic/.claude/ and agentic/.github/
    # still has the old layout, so its arm reads the path that exists there.
    layer = (REPO if arm == "with_skill" else BASE) / "agentic"
    if target == "living-doc-bdd-copilot":
        new, old = layer / ".github/agents" / f"{target}.agent.md", layer / "agents" / f"{target}.agent.md"
    else:
        new, old = layer / ".claude/skills" / target / "SKILL.md", layer / "skills" / target / "SKILL.md"
    return old if old.is_file() and not new.is_file() else new


count = 0
index = []
for tdir in sorted(IT.iterdir()):
    if not tdir.is_dir() or tdir.name.startswith("."):
        continue
    target = tdir.name
    for ed in sorted(tdir.iterdir()):
        md = ed / "eval_metadata.json"
        if not md.is_file():
            continue
        m = json.loads(md.read_text(encoding="utf-8"))
        prompt = m["prompt"]
        for k, v in STAGED.items():
            prompt = prompt.replace(k, str(STAGE / v))
        kind = "agent definition" if target == "living-doc-bdd-copilot" else "skill"
        for arm in ("with_skill", "old_skill"):
            for rd in sorted((ed / arm).glob("run-*")):
                out = rd / "outputs" / "answer.md"
                if out.is_file():
                    continue
                sf = skill_file(target, arm)
                project = None
                if {"project-fixture", "cli-playwright"} <= set(m.get("requires", [])):
                    project = STAGE / "shop" / "-".join(rd.relative_to(IT).parts)
                    if project.exists():
                        shutil.rmtree(project)
                    shutil.copytree(SHOP, project)
                    # The repository holds the fixture user as an example file; the run's copy gets the real name.
                    shutil.copyfile(project / ".env.playwright.example", project / ".env.playwright")
                workplace = (
                    f"""
The project this request is about is {project}. Run every command there and use it as the project root; its web app runs at the base_url in its .copilot/bdd/seed.yaml. Its test dependencies are not installed (`npm ci` there installs them).
"""
                    if project
                    else ""
                )
                writable = (
                    f"the one output file above and anything inside {project}"
                    if project
                    else "the one output file above"
                )
                # The staged project is the run's own copy, and a scan eval may edit it and re-run a scenario there.
                fixing = (
                    f"Produce an answer; change nothing outside {project}."
                    if project
                    else "Produce an answer; do not fix anything."
                )
                only_file = f"and write no other file outside {project}" if project else "and write no other file"
                txt = f"""You are executing ONE eval run for an agentic-layer benchmark. {fixing}

STEP 1. Read this {kind} file in full and follow it as your operating instructions for this task:
  {sf}
Read any file it references *outside* an `evals/` directory if you need it (its scripts, the shared skill, docs). Resolve relative references against `{sf.parent}`.

STEP 2. Answer this user request, acting as that {kind}:{workplace}
---
{prompt}
---

STEP 3. Write your complete answer to exactly this path, {only_file}:
  {out}

HARD RULES
- Do NOT read anything under any `evals/` directory, anywhere. Not the eval file, not a fixture, not a fixture-map. If a path you want contains `/evals/`, stop and do without it. (A roaming runner once pulled a sibling eval's fixture into an answer.)
- Everything on disk is READ-ONLY except {writable}.
- No git commands of any kind.
- Do not consult the other arm's copy of this {kind}, and do not look in `{BASE}` unless the path in STEP 1 is already there.
- Invoke no skill through a Skill tool. The file in STEP 1 is your only instruction set: a session in this repository can load the layer's current skills from `agentic/.claude/skills/`, and calling one would measure it instead of this arm's {kind}.
- Answer as the {kind} instructs, including when it tells you to refuse, to route elsewhere, or to ask for input you do not have. An honest "I cannot, because X" that follows the {kind} is a correct answer; do not invent ids, file contents, error codes or script output to look complete. Never claim you ran a script you did not run.
- Keep the answer self-contained: no "see above", no reference to this prompt.

FINAL MESSAGE: reply with exactly one line:
DONE <total_tokens_you_used> <elapsed_ms>
Give real figures from your own usage if you can see them; if you genuinely cannot, write `DONE missing missing`."""
                pf = rd / "prompt.txt"
                pf.write_text(txt, encoding="utf-8")
                count += 1
                index.append(f"{target}\t{ed.name}\t{arm}/{rd.name}\t{pf}")

(IT.parent / "prompt-index.tsv").write_text("\n".join(index) + "\n", encoding="utf-8")
print(f"{count} prompt files written")
