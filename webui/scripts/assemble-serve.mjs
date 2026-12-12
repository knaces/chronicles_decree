// Assembles webui/.serve/, the StaticRoot the Go binary serves (H-16).
// Each UI build owns its own folder; this script is the only thing that
// combines them, so dev and E2E never point at a source tree.
// Paths resolve from this file (webui/scripts/), never from cwd.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const UIS = ["default", "react"];

const webuiDir = dirname(dirname(fileURLToPath(import.meta.url)));
const serveDir = join(webuiDir, ".serve");

rmSync(serveDir, { recursive: true, force: true });
mkdirSync(serveDir, { recursive: true });

for (const ui of UIS) {
  const source = join(webuiDir, ui);
  if (!existsSync(join(source, "index.html"))) {
    console.warn(`serve:assemble: skip ${ui} (no ${ui}/index.html; build it first)`);
    continue;
  }
  cpSync(source, join(serveDir, ui), { recursive: true });
  console.log(`serve:assemble: ${ui} -> .serve/${ui}`);
}
