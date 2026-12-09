import * as actualRuntime from "../../i18n/runtime" with { rstest: "importActual" };
import { afterEach, describe, expect, it, rs } from "@rstest/core";

import { formatCpuPercent } from "./ResourceTelemetryDiagnostics.logic";

const runtime = rs.hoisted(() => ({ formattingLocale: "en" as string | undefined }));
rs.mock("../../i18n/runtime", () => ({
  ...actualRuntime,
  getFormattingLocale: () => runtime.formattingLocale,
}));

afterEach(() => {
  runtime.formattingLocale = "en";
});

describe("formatCpuPercent", () => {
  it("uses the app language's decimal separator", () => {
    runtime.formattingLocale = "de";
    expect(formatCpuPercent(12.34)).toBe("12,3");
  });

  it("keeps toFixed rounding and skips digit grouping", () => {
    expect(formatCpuPercent(0.15)).toBe((0.15).toFixed(1));
    expect(formatCpuPercent(1234.56)).toBe("1234.6");
  });
});
