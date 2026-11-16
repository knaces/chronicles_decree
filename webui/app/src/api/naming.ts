// Entity names carry a creation-day prefix ("7L7_Mira", "7L70_Mira").
// The prefix is storage identity; every user-facing label shows the
// display part. Keep the canonical name for API calls and selections.
const PREFIX = /^[0-9@A-Z]{3,4}_/;

export function displayName(name: string | null | undefined): string {
  if (!name) return "";
  return name.replace(PREFIX, "");
}
