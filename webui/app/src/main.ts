import "./components/app-shell";
import { captureWindowErrors } from "./state/log";

// Entry point: the shell handles routing (master vs child window).
captureWindowErrors();
