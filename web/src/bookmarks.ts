const key = "kengine.bookmarks";

export function listBookmarks(storage: Pick<Storage, "getItem"> = localStorage): string[] {
  try {
    const value = JSON.parse(storage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}

export function toggleBookmark(itemId: string, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): string[] {
  const current = listBookmarks(storage);
  const next = current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId];
  storage.setItem(key, JSON.stringify(next));
  return next;
}
