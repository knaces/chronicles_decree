import "./components/app-shell";
import { captureWindowErrors } from "./state/log";

// Entry point: the shell handles routing (master vs child window).
captureWindowErrors();

const bootAt = performance.now();
console.info("[chronicles] boot: UI module loaded", { href: location.href });
const bootDone = () => {
  console.info(`[chronicles] boot: window ready in ${Math.round(performance.now() - bootAt)}ms`);
};
if (document.readyState === "complete") bootDone();
else window.addEventListener("load", bootDone, { once: true });
