// Dev kitchen-sink route predicate (ui-chat-stream.md 9 A2.4). Pure: the UI is
// served under one folder segment (`/react`, `/default`) or root, so the sink
// lives at `<prefix>/dev/kitchen-sink` and nowhere deeper.

export function isKitchenSinkPath(pathname: string): boolean {
  const segments = pathname
    .replace(/\/{2,}/g, "/")
    .split("/")
    .filter((segment) => segment !== "");

  if (segments[segments.length - 1] !== "kitchen-sink") return false;
  if (segments.length === 2) return segments[0] === "dev";
  if (segments.length === 3) {
    return (
      segments[1] === "dev" &&
      (segments[0] === "react" || segments[0] === "default")
    );
  }
  return false;
}
