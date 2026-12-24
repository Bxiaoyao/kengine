export const homeKey = "kengine.home";
export const discoveryPagesKey = "kengine.discovery-pages";

export type HomeStart = "discover" | "roadmap" | "issue" | "review";

const starts = new Set<HomeStart>(["discover", "roadmap", "issue", "review"]);

export function preferredHome(storage: Pick<Storage, "getItem"> = localStorage): HomeStart {
  try {
    const value = storage.getItem(homeKey);
    if (value === "last") return "roadmap";
    return starts.has(value as HomeStart) ? value as HomeStart : "roadmap";
  } catch { return "roadmap"; }
}

export function saveHome(next: HomeStart, storage: Pick<Storage, "setItem"> = localStorage): void {
  storage.setItem(homeKey, next);
}

export function discoveryPagesEnabled(storage: Pick<Storage, "getItem"> = localStorage): boolean {
  try { return storage.getItem(discoveryPagesKey) !== "off"; } catch { return true; }
}

export function saveDiscoveryPages(enabled: boolean, storage: Pick<Storage, "setItem"> = localStorage): void {
  storage.setItem(discoveryPagesKey, enabled ? "on" : "off");
}
