"""Compare type-aware lint CLIs with the same input on each Actions runner."""

import json
import os
import re
import shutil
import subprocess
import time
from collections import Counter
from pathlib import Path
from statistics import median

temp = Path(os.environ["RUNNER_TEMP"])
tools = temp / "linters"
bins = tools / "node_modules/.bin"
results = temp / "results"
results.mkdir(exist_ok=True)
versions = json.loads((tools / "package.json").read_text())["dependencies"]
go_memory = os.getenv("GOMEMLIMIT", "default")
print("GOMEMLIMIT:", go_memory)


def output(*args, cwd=None):
    return subprocess.check_output(args, cwd=cwd, text=True)


# Apply the TS overrides in preset order, then keep exact matches at default options.
preset = json.loads(
    output(
        "node",
        "--input-type=module",
        "-e",
        """
    import { js, ts } from '@rslint/core';
    const configs = [js.configs.recommended, ...ts.configs.recommendedTypeChecked];
    console.log(JSON.stringify(Object.assign({}, ...configs.map(c => c.rules))));
""",
        cwd=tools,
    )
)
available = {
    ("@typescript-eslint/" if r["scope"] == "typescript" else "") + r["value"]: r
    for r in json.loads(output(bins / "oxlint", "--rules", "-f", "json"))
    if r["scope"] in ("eslint", "typescript")
}
enabled = {key for key, value in preset.items() if value != "off"}
rules = dict.fromkeys(sorted(enabled & available.keys()), "warn")
typed = [key for key in rules if available[key]["type_aware"]]
print("Excluded from the presets:", sorted(enabled - rules.keys()))
print("Oxlint type-aware rules:", typed)

ox = {"plugins": ["eslint", "typescript"], "categories": {"correctness": "off"}, "rules": rules}
rs = {
    "plugins": ["@typescript-eslint"],
    "languageOptions": {"parserOptions": {"projectService": True}},
    "rules": rules,
}
ox_config = Path("bench-oxlint.json")
rs_config = Path("bench-rslint.mjs")
ox_config.write_text(json.dumps(ox, indent=2))
rs_config.write_text("export default " + json.dumps([rs], indent=2))
for config in (ox_config, rs_config):
    shutil.copy(config, results)

# Exclude declaration files, generated sources and files outside TS projects.
tracked = set(output("git", "ls-files", "--", "apps", "packages").splitlines())
sources = set()
for area in ("apps", "packages"):
    for project in Path(area).glob("*/tsconfig.json"):
        config = json.loads(output(bins / "tsrs", "--showConfig", "-p", project))
        for name in config["files"]:
            path = project.parent / name
            if (
                path.is_relative_to(project.parent / "src")
                and path.suffix in (".ts", ".tsx")
                and not name.endswith((".d.ts", ".gen.ts", ".graphql.ts"))
            ):
                sources.add(str(path))
files = sorted(tracked & sources)
(results / "files.txt").write_text("\n".join(files) + "\n")
print(f"{len(files)} TS/TSX files, {len(rules)} rules, {len(typed)} marked type-aware by Oxlint")

oxlint = [bins / "oxlint", "--type-aware", "-c", ox_config]
rslint = [bins / "rslint", "-c", rs_config, "--format", "jsonline"]
active = json.loads(output(*oxlint, "--print-config"))["rules"]
assert active == {
    name.replace("@typescript-eslint/", "typescript/"): value for name, value in rules.items()
}
assert sorted(output(*oxlint, "--debug=files", *files).splitlines()) == files
commands = {
    "Oxlint + tsrs-lint": ([*oxlint, "-f", "json"], "tsrs-lint"),
    "Oxlint + tsgolint": ([*oxlint, "-f", "json"], "tsgolint"),
    "Rslint": (rslint, None),
}
times = {key: [] for key in commands}
rss = {}
counts = {}
processes = {}


def run(key, warmup=False):
    cmd, backend = commands[key]
    env = os.environ.copy()
    if backend:
        env["OXLINT_TSGOLINT_PATH"] = str(bins / backend)
    with (temp / "diagnostics").open("w") as log:
        start = time.perf_counter()
        proc = subprocess.Popen([*cmd, *files], env=env, stdout=log, start_new_session=True)
        if warmup:
            # Verify the selected backend and sample the entire process group outside timed runs.
            peak = 0
            seen = set()
            next_sample = 15
            print(f"Warming up {key}")
            while proc.poll() is None:
                total = 0
                for row in output("ps", "-axo", "pgid=,pid=,rss=,comm=").splitlines():
                    pgid, pid, size, name = row.split(None, 3)
                    if int(pgid) == proc.pid:
                        total += int(size)
                        # Linux comm can be "exe" after a binary re-executes via /proc/self/exe.
                        try:
                            executable = Path(f"/proc/{pid}/exe").readlink()
                        except FileNotFoundError:
                            executable = Path(name)
                        seen.add(executable.name)
                peak = max(peak, total)
                if time.perf_counter() - start >= next_sample and shutil.which("free"):
                    print(
                        f"{key} at {next_sample}s: {round(total / 1024)} MiB RSS, peak {round(peak / 1024)} MiB"
                    )
                    print(output("free", "-m"))
                    next_sample += 15
                time.sleep(0.1)
            rss[key] = round(peak / 1024)
            processes[key] = sorted(seen)
        code = proc.wait()
        elapsed = time.perf_counter() - start
    log = (temp / "diagnostics").read_text()
    if code:
        raise RuntimeError(f"{key} exited with {code}: {log[:500]}")
    if not backend:
        reports = Counter(json.loads(line)["ruleName"] for line in log.splitlines())
    else:
        data = json.loads(log)
        assert (data["number_of_files"], data["number_of_rules"]) == (len(files), len(rules))
        reports = Counter(
            d["code"]
            .replace("typescript(", "@typescript-eslint/")
            .removeprefix("eslint(")
            .removesuffix(")")
            for d in data["diagnostics"]
        )
    assert reports["@typescript-eslint/no-floating-promises"] > 0
    if warmup:
        print(f"{key} processes: {processes[key]}")
        if backend:
            # The tsrs-lint launcher executes the tsrs binary with --lint.
            assert backend.removesuffix("-lint") in processes[key], processes[key]
        counts[key] = reports
        print(f"{key} warmup: {sum(reports.values())} diagnostics, peak RSS ~{rss[key]} MiB")
    else:
        times[key].append(round(elapsed, 4))
        print(f"{key}: {elapsed:.4f}s, {sum(reports.values())} diagnostics")


trial = int(os.environ["TRIAL"])
keys = list(commands)
order = keys[trial - 1 :] + keys[: trial - 1]
for key in order:
    run(key, warmup=True)
# Rotate the starting CLI across runners and reverse each order for its paired round.
rotated = order[1:] + order[:1]
rounds = [order, order[::-1], rotated, rotated[::-1]]
for sequence in rounds:
    for key in sequence:
        run(key)

# Check per-rule file coverage separately so profiling cannot affect the measurements.
profile = subprocess.run(
    [*rslint, "--timing", "all", *files],
    text=True,
    check=True,
    stdout=subprocess.DEVNULL,
    stderr=subprocess.PIPE,
).stderr
(results / "rslint-timing.txt").write_text(profile)
coverage = {
    m[1]: int(m[2])
    for m in re.finditer(r"^(\S+)\s+\| native +\|[^|]+\| +(\d+)", profile, re.MULTILINE)
}
assert coverage == dict.fromkeys(rules, len(files)), profile

for name in rules:
    if len({counts[key][name] for key in commands}) > 1:
        print(f"{name}: " + ", ".join(f"{key} {counts[key][name]}" for key in commands))

report = {
    "versions": versions,
    "go_memory": go_memory,
    "files": len(files),
    "rules": len(rules),
    "typed": typed,
    "rounds": rounds,
    "processes": processes,
    "seconds": times,
    "peak_mib": rss,
    "diagnostics": counts,
}
(results / "benchmark.json").write_text(json.dumps(report, indent=2))
summary = [
    f"### Trial {trial} · GOMEMLIMIT {go_memory} · {len(files)} TS/TSX files · {len(rules)} shared rules",
    ", ".join(f"`{name}@{version}`" for name, version in versions.items()),
    "",
    "| CLI | Median | Wall times (s) | Warmup peak RSS | Diagnostics |",
    "| --- | ---: | --- | ---: | ---: |",
]
for key, samples in times.items():
    summary.append(
        f"| {key} | {median(samples):.3f}s | {samples} | ~{rss[key]} MiB | {sum(counts[key].values())} |"
    )
print("\n".join(summary))
Path(os.environ["GITHUB_STEP_SUMMARY"]).write_text("\n".join(summary) + "\n")
