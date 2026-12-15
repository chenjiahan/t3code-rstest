"""Compare the native TypeScript and tsrs compilers on the same workspace projects."""

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from statistics import median

temp = Path(os.environ["RUNNER_TEMP"])
modules = (temp / "checkers/node_modules").resolve()
results = temp / "results"
results.mkdir(exist_ok=True)
trial = int(os.environ["TRIAL"])
ts = json.loads((modules / "typescript/package.json").read_text())
rs = json.loads((modules / "tsrs/package.json").read_text())
if ts["gitHead"] != rs["tsrs"]["typescriptCommit"]:
    raise ValueError("The compilers must target the same TypeScript commit")
print("TypeScript", ts["version"], "tsrs", rs["version"], "upstream", ts["gitHead"])
bins = {
    "tsgo": next(modules.glob("@typescript/typescript-*/lib/tsc")),
    "tsrs": next(path for path in modules.glob("@tsrs/*/tsrs") if not path.parent.name.endswith("-musl")),
}
for exe in bins.values():
    subprocess.run([exe, "--version"], check=True)

# Use the same project boundaries as the repo's typecheck tasks. Marketing uses Astro.
configs = subprocess.check_output(["git", "ls-files", "*tsconfig.json"], text=True)
projects = [
    Path(config).parent
    for config in configs.splitlines()
    if not config.startswith(".repos/")
    and any(
        task.is_file() and "effect-tsgo tsrs --noEmit" in task.read_text()
        for task in (Path(config).with_name("package.json"), Path(config).with_name("vite.config.ts"))
    )
]
if len(projects) != 44:
    raise ValueError(f"Unexpected workspace selection: {projects}")
print(f"Checking {len(projects)} projects serially")


def check(project, name, iteration):
    # Composite projects write incremental state even with --noEmit.
    info = project / "tsconfig.tsbuildinfo"
    if info.exists():
        raise FileExistsError(info)
    exe = bins[name]
    args = [exe, "--noEmit"]
    if iteration == 0:
        args.append("--listFiles")
    dest = results / name / str(project).replace("/", "-")
    dest.mkdir(parents=True, exist_ok=True)
    log = dest / f"{iteration}.log"
    with log.open("wb") as output:
        start = time.perf_counter()
        with subprocess.Popen(args, cwd=project, stdout=output, stderr=subprocess.STDOUT) as child:
            _, status, usage = os.wait4(child.pid, 0)
            elapsed = time.perf_counter() - start
            child.returncode = os.waitstatus_to_exitcode(status)
    info.unlink(missing_ok=True)
    text = log.read_text()
    errors = len(re.findall(r"\berror TS\d+:", text))
    if child.returncode not in (0, 1, 2) or bool(child.returncode) != bool(errors):
        raise RuntimeError(f"{project} {name} exited {child.returncode}: {text[:1200]}")
    if iteration == 0:
        # Normalize the compiler-specific location of the bundled lib.*.d.ts files.
        files = sorted(
            line.replace(str(exe.parent) + "/", "<lib>/")
            for line in text.splitlines()
            if line.startswith("/")
        )
        if not files:
            raise ValueError(f"No files listed for {project} by {name}")
        (dest / "files.txt").write_text("\n".join(files) + "\n")
    return {
        "compiler": name,
        "project": str(project),
        "round": iteration,
        "seconds": elapsed,
        "peak_mib": usage.ru_maxrss / (1024**2 if sys.platform == "darwin" else 1024),
        "errors": errors,
    }


summaries = {name: [] for name in bins}
for iteration in range(5):
    order = list(bins)
    if (trial + iteration) % 2:
        order.reverse()
    for name in order:
        print(f"Round {iteration} ({'warmup' if not iteration else 'timed'}), {name}")
        rows = []
        for project in projects:
            row = check(project, name, iteration)
            rows.append(row)
            with (results / "measurements.jsonl").open("a") as log:
                print(json.dumps(row), file=log)
            if str(project).startswith("apps/"):
                print(f"  {project}: {row['seconds']:.3f}s, {row['peak_mib']:.0f} MiB, {row['errors']} errors")
        total = sum(r["seconds"] for r in rows)
        peak = max(r["peak_mib"] for r in rows)
        errors = sum(r["errors"] for r in rows)
        print(f"  Total: {total:.3f}s, peak {peak:.0f} MiB, {errors} errors")
        if iteration:
            summaries[name].append((total, peak, errors))
    if not iteration:
        for project in projects:
            manifest = Path(str(project).replace("/", "-")) / "files.txt"
            if (results / "tsgo" / manifest).read_bytes() != (results / "tsrs" / manifest).read_bytes():
                print(f"::warning::Different file lists for {project}. See the uploaded manifests.")

table = [
    f"### TypeScript {ts['version']} vs tsrs {rs['version']}",
    f"{len(projects)} projects, one warmup and four timed rounds. Medians per runner.",
    "",
    "| Compiler | Total time | Peak RSS | Diagnostics |",
    "| --- | ---: | ---: | ---: |",
]
for name, samples in summaries.items():
    seconds, peak, errors = map(median, zip(*samples))
    table.append(f"| {name} | {seconds:.2f} s | {peak:.0f} MiB | {errors:g} |")
print("\n".join(table))
with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
    print("\n".join(table), file=summary)
