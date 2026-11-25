import { css } from "lit";

// Shared presentation for one committed message turn.
//
// Both the history row (`chat-turn-row`) and the tail row (`last-reply`) use
// this sheet, so a post keeps exactly the same shape when it moves from the
// tail surface into history. Draft and pending boxes reuse the same shell with
// a dashed accent, which keeps the transcript visually continuous while text
// is still being generated.
export const turnStyles = css`
  :host {
    display: block;
  }
  .turn {
    padding: 4px 8px 6px;
    margin: 4px 8px;
    border-left: 3px solid var(--border);
    border-radius: 0 4px 4px 0;
    min-width: 0;
  }
  .turn.focused {
    background: rgba(124, 156, 255, 0.12);
    outline: 1px solid var(--accent);
  }
  .turn.selectable {
    cursor: pointer;
  }
  .turn.selectable:hover {
    outline: 1px dashed var(--accent);
  }
  .turn.selected {
    background: rgba(214, 168, 75, 0.12);
    outline: 1px solid #d6a84b;
  }
  .turn.user {
    border-left-color: var(--accent);
  }
  .turn.assistant {
    border-left-color: var(--success);
  }
  .turn.greeting {
    border-left-color: #9a7bd0;
  }
  .turn.system {
    border-left-color: var(--muted);
    color: var(--muted);
  }
  .turn.party {
    border-left-color: #c58b3e;
  }
  .turn.universe {
    border-left-color: #6f86bf;
  }
  .turn.draft,
  .turn.pending {
    border-left-style: dashed;
  }
  .turn.pending {
    background: rgba(255, 255, 255, 0.012);
  }
  .turn-head {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--font-hint);
    color: var(--muted);
    margin: 0 0 3px;
    min-height: 20px;
  }
  .turn-line {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .turn-line .turn-no {
    color: var(--fg);
    opacity: 0.85;
  }
  .turn-line .owner {
    color: var(--fg);
    font-weight: 600;
  }
  .turn-line .time {
    color: var(--muted);
  }
  .turn-line .badge {
    display: inline-block;
    margin-left: 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    padding: 0 6px;
    font-size: calc(var(--font-hint) - 1px);
    color: var(--muted);
    line-height: 15px;
  }
  .turn-line .badge.danger {
    color: var(--danger);
    border-color: var(--danger);
  }
  .turn-actions {
    display: flex;
    flex: 0 0 auto;
    gap: 2px;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    margin-left: auto;
    opacity: 0.55;
  }
  .turn:hover .turn-actions,
  .turn-actions:focus-within,
  .turn.actions-visible .turn-actions {
    opacity: 1;
  }
  .turn-text {
    min-width: 0;
  }
  .thinking {
    margin: 2px 0 4px;
    border: 1px dashed var(--border);
    border-radius: var(--radius);
    padding: 2px 6px;
    font-size: var(--font-hint);
    color: var(--muted);
  }
  .thinking summary {
    cursor: pointer;
    color: var(--muted);
  }
  .thinking-text {
    white-space: pre-wrap;
    margin-top: 4px;
    max-height: 260px;
    overflow: auto;
    font-style: italic;
  }
  .turn-summary {
    font-size: var(--font-hint);
    color: var(--muted);
    margin-bottom: 2px;
  }
  /* Phone history: compact rows, and the action cluster is always visible
     because touch has no hover. The details window keeps the full header. */
  @media (max-width: 640px) {
    .turn {
      margin: 3px 4px;
      padding: 4px 6px 6px;
    }
    .turn-head {
      gap: 6px;
      margin-bottom: 2px;
      flex-wrap: wrap;
    }
    .turn-actions {
      margin-left: auto;
    }
    .turn-line .time {
      display: none;
    }
    .turn-actions {
      opacity: 1;
      gap: 0;
    }
    .turn-text {
      font-size: var(--font-body);
      line-height: 1.45;
    }
  }
`;
