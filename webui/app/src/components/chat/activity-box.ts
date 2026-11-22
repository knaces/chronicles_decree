import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import "./status-bar";
import "./generation-queue";

// Activity status + active request/generation queue in one box.
export class ActivityBox extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        margin: 0;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--panel);
        overflow: hidden;
      }
      status-bar,
      generation-queue {
        display: block;
      }
    `,
  ];

  render() {
    return html`<status-bar></status-bar><generation-queue></generation-queue>`;
  }
}

customElements.define("activity-box", ActivityBox);
