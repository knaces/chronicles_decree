// Party panel reading/roster views: member rows, inline swipe carousels, and
// the recent committed-turn reader. The element owns state and persistence;
// these functions render and call back into it.
import { html } from "lit";
import { store } from "../../state/store";
import { characterAvatarURL } from "../../state/entity-images";
import type {
  Character,
  ChatTurn,
  DraftState,
  PartyConfig,
  PartyJob,
  PartyMember,
} from "../../api/types";
import type { SelectChangeDetail, SelectOption } from "../ui/ui-select";
import "./draft-carousel";
import "../ui/rich-text";
import "../ui/ui-popover";
import "../ui/ui-select";
import "../ui/entity-avatar";

export interface PartyManagerHost {
  _roster: PartyMember[];
  _jobs: Record<number, PartyJob>;
  _active: number;
  _error: string;
  _turns: ChatTurn[];
  _readTurn: ChatTurn | null;
  _readAnchor: HTMLElement | null;
  displayMode(): "panel" | "last-reply" | "both";
  memberConfig(member: PartyMember): PartyConfig;
  memberPresent(cfg: PartyConfig): boolean;
  triggerSummaryLabel(member: PartyMember): string;
  jobState(memberId: number): string;
  personaOptions(personas: Character[]): SelectOption[];
  partyDraft(memberId: number): DraftState | null;
  selectSwipe(draft: DraftState, index: number): Promise<void>;
  commit(draft: DraftState): Promise<void>;
  setPersona(member: PartyMember, persona: number): Promise<void>;
  toggle(member: PartyMember): Promise<void>;
  removeMember(member: PartyMember): Promise<void>;
  openTriggers(member: PartyMember): void;
  setPresent(member: PartyMember, present: boolean): Promise<void>;
  generateMember(member: PartyMember): void;
  restoreUserSlot(): Promise<void>;
  onKey(e: KeyboardEvent): void;
}

export function renderRoster(host: PartyManagerHost) {
  return html`
    ${host._error ? html`<div class="error">${host._error}</div>` : null}
    <div @keydown=${host.onKey}>
      ${host._roster?.length
        ? host._roster.map((member) => renderMember(host, member))
        : html`<div class="muted">No party members. Add one from Create / Import.</div>`}
      ${host._roster && !host._roster.some((member) => member.id === 0)
        ? html`<button @click=${() => void host.restoreUserSlot()}>restore user slot</button>`
        : null}
    </div>
  `;
}

function renderSwipe(host: PartyManagerHost, memberId: number) {
  // last-reply mode makes the tail the one place to read/swipe party text.
  if (host.displayMode() === "last-reply") return null;
  const draft = host.partyDraft(memberId);
  if (!draft) return null;
  return html`
    <draft-carousel
      .draft=${draft}
      .text=${draft.variants[draft.index] ?? ""}
      @select=${(e: CustomEvent<number>) => host.selectSwipe(draft, e.detail)}
      @commit=${() => host.commit(draft)}
    ></draft-carousel>
  `;
}

function renderMember(host: PartyManagerHost, member: PartyMember) {
  const cfg = host.memberConfig(member);
  const enabled = cfg.enabled ?? true;
  const present = host.memberPresent(cfg);
  const name = store.memberName(member.id);
  const isUserSlot = member.id === 0;
  const job = host._jobs[member.id];
  const active = host._active === member.id;
  const personas = store.characters.filter((c) => c.persona || c.id === member.persona);
  const avatar = store.characters.find((c) => c.id === member.persona);
  return html`
    <div
      class="member ${active ? "active" : ""} ${job?.state === "generating" ? "generating" : ""}"
      tabindex="0"
      @click=${() => store.setActivePartyMember(member.id)}
    >
      <div class="top">
        <span class="dot ${enabled ? "on" : "off"}"></span>
        <entity-avatar .src=${avatar ? characterAvatarURL(avatar.id, avatar.images) : ""} .name=${name} .size=${26}></entity-avatar>
        <span class="name">${name}${isUserSlot ? html`<span class="muted"> (user)</span>` : null}</span>
        <span class="meta">${isUserSlot ? "user slot" : host.triggerSummaryLabel(member)} · ${host.jobState(member.id)}</span>
      </div>
      ${isUserSlot
        ? html`<div class="persona">
            <label>user persona
              <ui-select
                .items=${host.personaOptions(personas)}
                .value=${member.persona}
                placeholder="original user (no persona)"
                searchable
                virtual
                row-height="30"
                menu-height="260"
                empty-text="Original user only"
                @change=${(e: CustomEvent<SelectChangeDetail>) =>
                  host.setPersona(member, Number(e.detail.key) || 0)}
              ></ui-select>
              ${personas.some((c) => c.persona)
                ? null
                : html`<span class="muted">No self personas. Mark a character as self persona in the library.</span>`}
            </label>
          </div>`
        : null}
      ${job && !(host.partyDraft(member.id)?.total)
        ? html`<div class="job" title=${job.text ?? ""}>${job.state}${job.text ? html` · ${job.text}` : ""}</div>`
        : null}
      ${renderSwipe(host, member.id)}
      <div class="member-actions">
        ${isUserSlot
          ? null
          : html`<button
              class="icon"
              title="Generate this member's reaction now (bypasses triggers)"
              ?disabled=${job?.state === "generating"}
              @click=${(e: Event) => {
                e.stopPropagation();
                host.generateMember(member);
              }}
            >⚡</button>`}
        ${isUserSlot
          ? null
          : html`<button
              title="Adjust this member's concurrent triggers"
              @click=${(e: Event) => {
                e.stopPropagation();
                host.openTriggers(member);
              }}
            >⚙ triggers</button>`}
        ${isUserSlot
          ? null
          : html`<button
              @click=${(e: Event) => {
                e.stopPropagation();
                void host.toggle(member);
              }}
            >${enabled ? "disable" : "enable"}</button>`}
        ${isUserSlot
          ? null
          : html`<button
              @click=${(e: Event) => {
                e.stopPropagation();
                void host.setPresent(member, !present);
              }}
            >${present ? "offstage" : "onstage"}</button>`}
        <button
          @click=${(e: Event) => {
            e.stopPropagation();
            void host.removeMember(member);
          }}
        >remove</button>
      </div>
    </div>
  `;
}

/** Recent committed party turns, shown when the panel is a reading surface. */
export function renderCommitted(host: PartyManagerHost) {
  if (host.displayMode() === "last-reply") return null;
  const recent = host._turns
    .filter((turn) => turn.role === "assistant" && (turn.member ?? 0) > 0)
    .slice(-6)
    .reverse();
  if (recent.length === 0) return null;
  return html`
    <div class="committed">
      <div class="committed-head">
        <h4>Committed</h4>
        <span class="muted">${recent.length} recent</span>
      </div>
      ${recent.map(
        (turn) => html`<div
          class="committed-row"
          title="Open the full turn text"
          @click=${(e: MouseEvent) => {
            host._readAnchor = e.currentTarget as HTMLElement;
            host._readTurn = turn;
          }}
        >
          <span class="committed-name">${store.memberName(turn.member ?? 0)}</span>
          <span class="committed-text">${turn.text}</span>
        </div>`,
      )}
    </div>
    <ui-popover
      .open=${host._readTurn !== null}
      .anchor=${host._readAnchor}
      placement="bottom-end"
      label=${host._readTurn ? `Turn ${host._readTurn.id}` : "Party turn"}
      @popover-close=${() => {
        host._readTurn = null;
        host._readAnchor = null;
      }}
    >
      ${host._readTurn
        ? html`
            <div class="read-head">
              <strong>${store.memberName(host._readTurn.member ?? 0)}</strong>
              <span class="muted">#${host._readTurn.id}</span>
              <span class="spacer"></span>
              <button
                class="ghost"
                @click=${() => {
                  host._readTurn = null;
                  host._readAnchor = null;
                }}
              >close</button>
            </div>
            <div class="read-body"><rich-text .text=${host._readTurn.text}></rich-text></div>
          `
        : null}
    </ui-popover>
  `;
}
