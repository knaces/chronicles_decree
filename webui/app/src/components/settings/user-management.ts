import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import "./settings-users";

// Full-screen account management surface for admins.
export class UserManagement extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 55;
        display: flex;
        flex-direction: column;
        background: var(--bg);
      }
      header {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        padding: var(--space-2);
        border-bottom: 1px solid var(--border);
        background: var(--panel);
      }
      .spacer {
        flex: 1;
      }
      main {
        flex: 1;
        overflow: auto;
        padding: var(--space-3);
      }
    `,
  ];

  render() {
    return html`
      <header>
        <strong>Users</strong>
        <span class="spacer"></span>
        <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
      </header>
      <main><settings-users></settings-users></main>
    `;
  }
}

customElements.define("user-management", UserManagement);
