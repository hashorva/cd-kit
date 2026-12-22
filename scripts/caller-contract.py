#!/usr/bin/env python3
"""Do the caller files an earlier or later release installed still work with
this version of cd-kit?

    caller-contract.py --kit <version> <callers> [<callers> ...]

<version> and <callers> are git refs (a tag, a commit), or "." for the files on
disk. The callers are the templates/ at each ref: what install.sh wrote into the
repositories that installed or updated at that release. Every repository calls
the reusable workflows through the moving vX tag, but its own caller files change
only when its update pull request merges, so vX has to work with older callers,
and with newer ones after a rollback.

GitHub refuses to start a workflow at all when a caller passes an input or a
secret the called workflow does not have, leaves out a required one, or grants
fewer permissions than a called job asks for: no CI, no gate and no deploy, in
every repository at once. A renamed output fails silently, as an empty string.
This finds all of these before the vX tag moves. Exit 1 lists every break.
"""
import argparse
import re
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
USES = re.compile(r"^hashorva/cd-kit/(\.github/workflows/[\w.-]+\.yml)@")
LEVEL = {"none": 0, "read": 1, "write": 2}


def git(*args):
    return subprocess.run(["git", "-C", str(ROOT), *args], check=True, capture_output=True, text=True).stdout


def templates(ref):
    """{name: text} of the caller files at ref."""
    if ref == ".":
        return {p.name: p.read_text() for p in sorted((ROOT / "templates").glob("*.yml"))}
    names = git("ls-tree", "--name-only", ref, "templates/").split()
    return {Path(n).name: git("show", f"{ref}:{n}") for n in names if n.endswith(".yml")}


def workflow(ref, path):
    """The parsed workflow at ref, or None when that version does not have it."""
    if ref == ".":
        file = ROOT / path
        return yaml.safe_load(file.read_text()) if file.is_file() else None
    if not git("ls-tree", "--name-only", ref, path).strip():
        return None
    return yaml.safe_load(git("show", f"{ref}:{path}"))


def permissions(value):
    """{scope: level}, or a level for every scope, or None when not declared."""
    if value is None:
        return None
    if isinstance(value, str):
        return LEVEL[value.removesuffix("-all")]
    return {scope: LEVEL[level] for scope, level in value.items()}


def level(granted, scope):
    return granted if isinstance(granted, int) else granted.get(scope, 0)


def breaks(name, text, kit, load):
    caller = yaml.safe_load(text)
    for job_id, job in caller["jobs"].items():
        match = USES.match(job.get("uses", ""))
        if not match:
            continue
        where = f"{name}, job {job_id}"
        called = load(match[1])
        if called is None:
            yield f"{where}: calls {match[1]}, which does not exist"
            continue
        file = Path(match[1]).name
        # PyYAML reads the key `on` as the boolean True.
        call = (called.get(True) or called.get("on") or {}).get("workflow_call") or {}

        for kind, passed in (("input", job.get("with") or {}), ("secret", job.get("secrets") or {})):
            declared = call.get(f"{kind}s") or {}
            if passed == "inherit":
                continue
            for key in passed:
                if key not in declared:
                    yield f"{where}: passes the {kind} {key}, which {file} does not have"
            for key, spec in declared.items():
                if (spec or {}).get("required") and key not in passed:
                    yield f"{where}: does not pass the {kind} {key}, which {file} requires"

        outputs = call.get("outputs") or {}
        for key in sorted(set(re.findall(rf"needs\.{re.escape(job_id)}\.outputs\.([\w-]+)", text))):
            if key not in outputs:
                yield f"{where}: its output {key} is read, but {file} does not have it"

        granted = permissions(job.get("permissions", caller.get("permissions")))
        if granted is None:
            continue
        for called_id, called_job in called["jobs"].items():
            asked = permissions(called_job.get("permissions", called.get("permissions")))
            if asked is None:
                continue
            if isinstance(asked, int):
                if asked and not (isinstance(granted, int) and granted >= asked):
                    yield f"{where}: {file} job {called_id} asks for more permissions than the caller grants"
                continue
            for scope, need in asked.items():
                if need > level(granted, scope):
                    names = {v: k for k, v in LEVEL.items()}
                    yield (f"{where}: {file} job {called_id} asks for {scope}: {names[need]}, "
                           f"but the caller grants {names[level(granted, scope)]}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--kit", required=True)
    parser.add_argument("callers", nargs="+")
    args = parser.parse_args()

    cache = {}

    def load(path):
        if path not in cache:
            cache[path] = workflow(args.kit, path)
        return cache[path]

    kit = "this version" if args.kit == "." else args.kit
    broken = 0
    for ref in args.callers:
        found = [b for name, text in templates(ref).items() for b in breaks(name, text, args.kit, load)]
        broken += len(found)
        for b in found:
            print(f"BREAK caller files of {ref} on {kit}: {b}")
        if not found:
            print(f"ok    caller files of {ref} work with {kit}")
    return 1 if broken else 0


if __name__ == "__main__":
    sys.exit(main())
