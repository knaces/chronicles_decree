// The shell's global/brand menu (P2 shell, P1 ui-switch; ui-cutover.md 7.3
// row 12). One Mantine `Menu` trigger in the header: it reads `GET /uis` once
// on open and offers one target per served UI through `host/ui-switch.ts`.
// Choosing a target asks the one multi-surface leave guard first (plan 4.7
// path 11) and never touches `location.assign` directly.
//
// `/uis` is cosmetic for the shell: a failed read logs and disables the
// submenu, never rejecting into the page.

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { Menu, Text } from "@mantine/core";
import { apiJSON } from "../api/http";
import { Z } from "../design/z-index";
import { switchUi } from "../host/ui-switch";
import { assertCanLeaveAll } from "./tabs/dirty-guard";

// The brand text stays visually identical to the old header label; the reset
// only strips the native button chrome so it reads as the same brand row.
const TRIGGER_STYLE: CSSProperties = {
  appearance: "none",
  display: "block",
  background: "transparent",
  border: 0,
  padding: 0,
  margin: 0,
  color: "inherit",
  fontFamily: "inherit",
  textAlign: "left",
  cursor: "pointer",
};

export interface ServedUi {
  id: string;
  name: string;
  version: string;
  apiVersion?: number;
  entry: string;
  hasMetadata: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Total read of the `/uis` list: malformed rows are skipped, never thrown. */
export function parseServedUis(body: unknown): ServedUi[] {
  if (!Array.isArray(body)) return [];
  const list: ServedUi[] = [];
  for (const item of body) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id : "";
    if (id === "") continue;
    const ui: ServedUi = {
      id,
      name: typeof item.name === "string" ? item.name : "",
      version: typeof item.version === "string" ? item.version : "",
      entry:
        typeof item.entry === "string" && item.entry !== "" ? item.entry : "index.html",
      hasMetadata: item.hasMetadata === true,
    };
    if (typeof item.apiVersion === "number") ui.apiVersion = item.apiVersion;
    list.push(ui);
  }
  return list;
}

/** The target label carries the id whenever the display name differs from it. */
export function servedUiLabel(ui: Pick<ServedUi, "id" | "name">): string {
  const name = ui.name.trim();
  if (name === "" || name.toLowerCase() === ui.id.toLowerCase()) return ui.id;
  return `${name} (${ui.id})`;
}

export interface GlobalMenuProps {
  chatId?: string | null;
  /**
   * The route-surface overlay (settings/library) paints above the shell. The
   * header stays below it, so the trigger alone raises one band above
   * `Z.routeSurface` (still below modals/menus) to stay reachable there.
   */
  elevated?: boolean;
}

export function GlobalMenu({ chatId, elevated = false }: GlobalMenuProps): ReactElement {
  const [uis, setUis] = useState<ServedUi[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const requested = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const loadServed = useCallback(() => {
    if (requested.current) return;
    requested.current = true;
    void apiJSON<unknown>("/uis")
      .then((body) => {
        if (!alive.current) return;
        setUis(parseServedUis(body));
      })
      .catch((error: unknown) => {
        console.warn("shell: failed to read served UIs", error);
        if (alive.current) setFailed(true);
      });
  }, []);

  const choose = useCallback(
    (target: string) => {
      void switchUi(target, {
        chatId: chatId ?? undefined,
        guard: () => assertCanLeaveAll(),
      });
    },
    [chatId],
  );

  const triggerStyle: CSSProperties = elevated
    ? { ...TRIGGER_STYLE, position: "relative", zIndex: Z.routeSurface + 1 }
    : TRIGGER_STYLE;

  return (
    <Menu
      withinPortal
      position="bottom-start"
      shadow="md"
      onOpen={loadServed}
      // Menu defaults include `keydown` for outside clicks; the shell owns the
      // one document keydown listener (KeyScope), and Escape closes the popover.
      clickOutsideEvents={["mousedown", "touchstart"]}
    >
      <Menu.Target>
        <Text
          component="button"
          type="button"
          aria-label="Global menu"
          size="sm"
          fw={600}
          truncate
          style={triggerStyle}
        >
          Chronicles Decree
        </Text>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Sub opened={subOpen} onChange={setSubOpen} position="right-start">
          <Menu.Sub.Item
            disabled={failed}
            onClick={() => {
              if (!failed) setSubOpen(true);
            }}
          >
            Switch UI
          </Menu.Sub.Item>
          <Menu.Sub.Dropdown>
            {failed ? (
              <Menu.Item disabled>UI list unavailable</Menu.Item>
            ) : uis === null ? (
              <Menu.Item disabled>Loading UIs...</Menu.Item>
            ) : uis.length === 0 ? (
              <Menu.Item disabled>No served UIs</Menu.Item>
            ) : (
              uis.map((ui) => (
                <Menu.Item key={ui.id} onClick={() => choose(ui.id)}>
                  {servedUiLabel(ui)}
                </Menu.Item>
              ))
            )}
          </Menu.Sub.Dropdown>
        </Menu.Sub>
      </Menu.Dropdown>
    </Menu>
  );
}
