import { describe, expect, it } from "vitest";
import { discoveryPagesEnabled, preferredHome, saveDiscoveryPages, saveHome } from "./home";

describe("startup preference", () => {
  it("keeps the last topic unless another start page is chosen", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };
    expect(preferredHome(storage)).toBe("roadmap");
    saveHome("discover", storage);
    expect(preferredHome(storage)).toBe("discover");
    saveHome("review", storage);
    expect(preferredHome(storage)).toBe("review");
    saveHome("issue", storage);
    expect(preferredHome(storage)).toBe("issue");
    values.set("kengine.home", "last");
    expect(preferredHome(storage)).toBe("roadmap");
    expect(discoveryPagesEnabled(storage)).toBe(true);
    saveDiscoveryPages(false, storage);
    expect(discoveryPagesEnabled(storage)).toBe(false);
  });
});
