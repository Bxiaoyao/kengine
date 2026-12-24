export type View = "roadmap" | "issue" | "reader" | "map" | "discover" | "review";
export type WorkspaceView = Exclude<View, "reader">;

export interface Route {
  topicId: string;
  view: View;
  itemId?: string;
  nodeId?: string;
  from?: WorkspaceView;
}

export function workspaceView(value?: string): Exclude<WorkspaceView, "discover" | "review"> {
  return value === "map" || value === "issue" ? value : "roadmap";
}

function readerFrom(value?: string): WorkspaceView {
  return value === "discover" || value === "review" ? value : workspaceView(value);
}

export function parseRoute(hash: string): Route {
  try {
    const [first = "", view, id, from, nodeId] = hash.replace(/^#/u, "").split("/").map(decodeURIComponent);
    if (first === "discover" || (!first && view === "discover")) return { topicId: "", view: "discover" };
    if (first === "review" || (!first && view === "review")) return { topicId: "", view: "review" };
    if (view === "reader" && id) {
      return { topicId: first, view, itemId: id, from: readerFrom(from), nodeId };
    }
    return { topicId: first, view: workspaceView(view), nodeId: view === "roadmap" ? id : undefined };
  } catch {
    return { topicId: "", view: "roadmap" };
  }
}

export function routeHash(route: Route): string {
  if (route.view === "discover") return "discover";
  if (route.view === "review") return "review";
  const segments = [route.topicId, route.view];
  if (route.view === "reader" && route.itemId) {
    segments.push(route.itemId, route.from ?? "roadmap");
    if (route.nodeId) segments.push(route.nodeId);
  } else if (route.view === "roadmap" && route.nodeId) {
    segments.push(route.nodeId);
  }
  return segments.map(encodeURIComponent).join("/");
}
