// Shared chrome for the window-native chat readers (ui-remaining-surfaces.md 13
// P5.4a row 1). One flex column: a single wrapping header row with icon, title,
// meta count, search, and action slots, the body as the only scroll owner, and an
// optional footer. `history` and `turn-detail` are the two consumers.
//
// This module adds no Suspense and no error boundary: `surfaces/open.ts`
// `SurfaceBody` already owns the lazy body's skeleton fallback and its retryable
// error block (C-2), and a second boundary here would swallow that Retry. It also
// never sets `data-ui-ready`: the body sets it after its own first content frame,
// exactly like `media-panel.tsx`, so the skeleton/error/content swap stays the
// body's decision. `title` is optional because a window frame draws the title
// already; a rail panel and a popout keep it as their only heading.

import type { CSSProperties, ReactElement, ReactNode, Ref } from "react";
import type { SurfaceKind } from "./types";

export interface SurfaceFrameProps {
  /** Written to `data-ui-surface`; the bodies' only styling anchor. */
  surface: SurfaceKind;
  icon?: ReactNode;
  /** Omitted by both P5.4a bodies (window chrome draws it). */
  title?: ReactNode;
  /** Count or short label, e.g. "3 of 120 turns". */
  meta?: ReactNode;
  search?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  /** The scroll body, so a body's virtualizer can measure the same element. */
  bodyRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  height: "100%",
  minWidth: 0,
  minHeight: 0,
};

const HEADER_STYLE: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "var(--ui-space-2)",
  padding: "6px 8px",
  minWidth: 0,
  flex: "0 0 auto",
  borderBottom: "1px solid var(--ui-border)",
};

const TITLE_STYLE: CSSProperties = {
  fontWeight: 600,
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

/** Search and actions stay one right-aligned group that wraps with the row. */
const SLOTS_STYLE: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "var(--ui-space-2)",
  marginLeft: "auto",
  minWidth: 0,
};

const BODY_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  overflow: "auto",
};

const FOOTER_STYLE: CSSProperties = {
  flex: "0 0 auto",
  borderTop: "1px solid var(--ui-border)",
};

export function SurfaceFrame(props: SurfaceFrameProps): ReactElement {
  const { surface, icon, title, meta, search, actions, footer, bodyRef, children } = props;
  return (
    <div data-ui-surface={surface} style={ROOT_STYLE}>
      <div data-ui-surface-header="true" style={HEADER_STYLE}>
        {icon === undefined ? null : (
          <span data-ui-surface-icon="true" style={{ display: "inline-flex" }}>
            {icon}
          </span>
        )}
        {title === undefined ? null : (
          <span data-ui-surface-title="true" style={TITLE_STYLE}>
            {title}
          </span>
        )}
        {meta === undefined ? null : <span data-ui-surface-meta="true">{meta}</span>}
        <div data-ui-surface-slots="true" style={SLOTS_STYLE}>
          {search}
          {actions}
        </div>
      </div>
      <div ref={bodyRef} data-ui-surface-body="true" style={BODY_STYLE}>
        {children}
      </div>
      {footer === undefined ? null : (
        <div data-ui-surface-footer="true" style={FOOTER_STYLE}>
          {footer}
        </div>
      )}
    </div>
  );
}
