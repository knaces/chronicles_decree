import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import "./last-reply";

// Reply tray wrapper; generation boxes live in last-reply.
export class ReplyTray extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        padding: 0 0 4px;
        min-height: 0;
        max-height: 50%;
        overflow-y: auto;
        overscroll-behavior: contain;
        scrollbar-gutter: stable;
      }
    `,
  ];

  render() {
    return html`<last-reply></last-reply>`;
  }
}

customElements.define("reply-tray", ReplyTray);
