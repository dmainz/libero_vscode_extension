import { describe, expect, it } from "vitest";
import { compareVersions, relateVersions, releaseOf } from "../src";

describe("versions", () => {
  it("compares numerically", () => {
    expect(compareVersions("2025.2", "2026.1")).toBe(-1);
    expect(compareVersions("2026.1", "2026.1.0.0")).toBe(0);
    expect(compareVersions("2026.10", "2026.9")).toBe(1);
  });
  it("relates project and install releases", () => {
    expect(relateVersions("2026.1", "2026.1.0.17")).toBe("same");
    expect(relateVersions("2025.2", "2026.1")).toBe("projectOlder");
    expect(relateVersions("2026.2", "2026.1")).toBe("projectNewer");
    expect(relateVersions("", "2026.1")).toBe("unknown");
  });
  it("releaseOf strips a v prefix and service-pack fields", () => {
    expect(releaseOf("v2024.2")).toBe("2024.2");
    expect(releaseOf("2026.1.0.17")).toBe("2026.1");
  });
});
