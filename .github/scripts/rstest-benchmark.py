"""Compare two Rstest builds on one Linux runner per t3code workspace."""
import hashlib
import json
import os
import platform
import statistics
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path.cwd()
T3 = ROOT / "t3code"
OUT = ROOT / "results"
OUT.mkdir(exist_ok=True)
CONFIG = Path(__file__).with_suffix(".mts").resolve()
VERSIONS = {
    "beta": (T3 / "node_modules/@rstest/core/bin/rstest.js", "1.0.0-beta.2"),
    "main": (ROOT / "rstest/packages/core/bin/rstest.js", "1.0.0-rc.0"),
}
SCOPE, FILES, CASES = {
    "provider-core": ("packages/provider-core", 22, 137),
    "shared": ("packages/shared", 125, 1142),
    "client-runtime": ("packages/client-runtime", 198, 1759),
    "web": ("apps/web", 365, 3626),
}[sys.argv[1]]
PAGE_MIB = os.sysconf("SC_PAGE_SIZE") / 1048576


def sample(group):
    # Each CLI gets a new session. Sum simultaneous RSS, not per-PID maxima.
    total = host = 0
    for pid in os.listdir("/proc"):
        if not pid.isdigit():
            continue
        try:
            if os.getpgid(int(pid)) != group:
                continue
            with open(f"/proc/{pid}/statm") as stat:
                rss = int(stat.read().split()[1]) * PAGE_MIB
        except (OSError, IndexError):
            continue
        total += rss
        if int(pid) == group:
            host = rss
    return total, host


def measure(version, iteration):
    cli, expected = VERSIONS[version]
    output = OUT / f"{version}-{iteration}.json"
    cmd = ["node", str(cli), "run", "-c", str(CONFIG), "--pool", "forks", "--pool.maxWorkers", "4"]
    env = dict(os.environ, BENCH_OUTPUT=str(output), CI="1")
    env["PATH"] = f"{T3 / SCOPE}/node_modules/.bin:{T3}/node_modules/.bin:" + env["PATH"]
    start = last = time.monotonic()
    child = subprocess.Popen(cmd, cwd=T3 / SCOPE, env=env, start_new_session=True)
    peak = host_peak = children_peak = integral = previous = count = 0
    while True:
        pid, status, usage = os.wait4(child.pid, os.WNOHANG)
        now = time.monotonic()
        integral += previous * (now - last)
        last = now
        if pid:
            child.returncode = os.waitstatus_to_exitcode(status)
            break
        previous, host = sample(child.pid)
        peak = max(peak, previous)
        host_peak = max(host_peak, host)
        children_peak = max(children_peak, previous - host)
        count += 1
        time.sleep(0.009)

    elapsed = now - start
    report = json.loads(output.read_text())
    if child.returncode or report["status"] != "passed" or report.get("unhandledErrors"):
        print(report["summary"])
        for test in report["tests"]:
            if test["status"] == "failed":
                print(test["testPath"], test["fullName"], str(test.get("errors"))[:800])
        raise RuntimeError(f"Test failure in {version} run {iteration}")
    assert report["version"] == expected
    files = sorted((f["testPath"], f["status"]) for f in report["files"])
    cases = sorted((t["testPath"], t["fullName"], t["status"]) for t in report["tests"])
    assert (len(files), len(cases)) == (FILES, CASES), report["summary"]
    assert not any(".browser.test." in name for name, _ in files)
    signature = hashlib.sha256(json.dumps([files, cases]).encode()).hexdigest()
    assert peak > host_peak > 0
    return dict(scope=SCOPE, runner=version, iteration=iteration, **report["summary"],
                wall_s=round(elapsed, 4), cpu_s=round(usage.ru_utime + usage.ru_stime, 4),
                peak_mib=peak, avg_mib=round(integral / elapsed, 3), host_mib=host_peak,
                children_mib=children_peak, samples=count, signature=signature,
                build_ms=report["durationMs"]["build"], tests_ms=report["durationMs"]["tests"])


print(platform.platform(), "vCPUs", os.cpu_count())
print(next(line.strip() for line in open("/proc/cpuinfo") if line.startswith("model name")))
print(next(line.strip() for line in open("/proc/meminfo") if line.startswith("MemTotal")))
subprocess.run(["node", "-v"], check=True)
rows = []
for i in range(5):
    for key in (["beta", "main"] if i % 2 == 0 else ["main", "beta"]):
        row = measure(key, i)
        print("MEASUREMENT", json.dumps(row))
        rows.append(row)
        (OUT / "measurements.json").write_text(json.dumps(rows, indent=2))
        assert row["signature"] == rows[0]["signature"], "File, title or status mismatch"

with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
    print(f"### {SCOPE} · {FILES} files · {CASES} tests", file=summary)
    print("Four paired runs after one warm-up each, 4 forks. Medians, lower is better.", file=summary)
    print("\n| Metric | beta.2 | main (584b6c3a) | Change |", file=summary)
    print("| --- | ---: | ---: | ---: |", file=summary)
    for metric in ["wall_s", "cpu_s", "peak_mib", "avg_mib", "host_mib", "children_mib", "build_ms", "tests_ms"]:
        a, b = [statistics.median(r[metric] for r in rows if r["iteration"] and r["runner"] == k)
                for k in VERSIONS]
        line = f"| {metric} | {a:.3f} | {b:.3f} | {(b/a-1):+.2%} |"
        print(line)
        print(line, file=summary)
