// Rstest 0.12.6 blocks self-targeted process.kill calls, including Node's signal-zero existence probe.
import { afterAll } from "@rstest/core";

const guardedKill = process.kill;
const probe: typeof process.kill = (pid, signal) =>
  pid === process.pid && signal === 0 ? true : guardedKill.call(process, pid, signal);

process.kill = probe;
afterAll(() => {
  process.kill = guardedKill;
});
