"""Replay a lint benchmark artifact with and without Oxlint's type-aware rules."""

import json
import os
import subprocess
import time
from pathlib import Path

root = Path(os.environ["RUNNER_TEMP"])
inputs = root / "results"
bins = root / "linters/node_modules/.bin"
out = root / "profiles"
out.mkdir()
meta = json.loads((inputs / "benchmark.json").read_text())
files = (inputs / "files.txt").read_text().splitlines()
assert len(files) == meta["files"]
print(meta["versions"], len(files), "files")
print("GOMEMLIMIT:", os.getenv("GOMEMLIMIT", "default"))

commands = {}
for subset in ("all", "reduced"):
    # Keep projectService on. Removing these rules does not remove all compiler work.
    ox = json.loads((inputs / "bench-oxlint.json").read_text())
    if subset == "reduced":
        for name in meta["typed"]:
            del ox["rules"][name]
    rs = {
        "plugins": ["@typescript-eslint"],
        "languageOptions": {"parserOptions": {"projectService": True}},
        "rules": ox["rules"],
    }
    oxconfig = Path(f"bench-{subset}.json")
    rsconfig = Path(f"bench-{subset}.mjs")
    oxconfig.write_text(json.dumps(ox))
    rsconfig.write_text("export default " + json.dumps([rs]))
    print(subset, len(ox["rules"]), "rules")
    typed = ["--type-aware"] if subset == "all" else []
    commands["ox-" + subset] = [bins / "oxlint", *typed, "-c", oxconfig, "-f", "json"]
    commands["rs-" + subset] = [bins / "rslint", "-c", rsconfig, "--format", "jsonline"]


def run(key, warmup):
    cmd = commands[key].copy()
    rslint = key.startswith("rs-")
    if warmup and rslint:
        cmd.extend(["--cpuprof", out / f"{key}.pprof"])
    env = dict(os.environ, OXLINT_TSGOLINT_PATH=str(bins / "tsrs-lint"))
    with (root / "diagnostics").open("w") as log:
        start = time.perf_counter()
        subprocess.run([*cmd, *files], env=env, stdout=log, check=True)
        seconds = time.perf_counter() - start
    text = (root / "diagnostics").read_text()
    if rslint:
        count = len(text.splitlines())
    else:
        data = json.loads(text)
        assert data["number_of_files"] == len(files)
        count = len(data["diagnostics"])
    if key.endswith("-all"):
        ref = "Rslint" if rslint else "Oxlint + tsrs-lint"
        assert count == sum(meta["diagnostics"][ref].values())
    print("warmup" if warmup else "timed", key, round(seconds, 3), "seconds,", count, "diagnostics")
    return {"seconds": seconds, "diagnostics": count}


order = list(commands)
if int(os.environ["TRIAL"]) % 2 == 0:
    order.reverse()
for key in order:
    run(key, True)
times = {key: run(key, False) for key in reversed(order)}
(out / "timings.json").write_text(json.dumps(times, indent=2))
