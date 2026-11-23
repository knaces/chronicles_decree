// Chat workspace rail state: party/activity drawers and the media rail.
//
// The shell renders the toggles and `chat-workspace` consumes the props, so
// the state lives in one store both can read. Narrow layouts allow one drawer
// at a time; opening the party window or the media window temporarily hides
// the docked rail and restores it when the child window closes.
import { isNarrowLayout } from "./viewport";

export interface RailsSnapshot {
  partyOpen: boolean;
  activityOpen: boolean;
  mediaCollapsed: boolean;
}

type Listener = (snapshot: RailsSnapshot) => void;

class RailsStore {
  private state: RailsSnapshot = {
    partyOpen: true,
    activityOpen: false,
    mediaCollapsed: false,
  };
  private partyBeforeWindow = true;
  private mediaBeforeWindow = false;
  private listeners = new Set<Listener>();

  get snapshot(): RailsSnapshot {
    return this.state;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  /** Restores the initial docked state (tests and a fresh shell). */
  reset(): void {
    this.partyBeforeWindow = true;
    this.mediaBeforeWindow = false;
    this.update({ partyOpen: true, activityOpen: false, mediaCollapsed: false });
  }

  private update(patch: Partial<RailsSnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  toggleParty(): void {
    const partyOpen = !this.state.partyOpen;
    this.update({
      partyOpen,
      activityOpen: partyOpen && isNarrowLayout() ? false : this.state.activityOpen,
    });
  }

  toggleActivity(): void {
    const activityOpen = !this.state.activityOpen;
    this.update({
      activityOpen,
      partyOpen: activityOpen && isNarrowLayout() ? false : this.state.partyOpen,
    });
  }

  toggleMedia(): void {
    this.update({ mediaCollapsed: !this.state.mediaCollapsed });
  }

  close(): void {
    this.update({ partyOpen: false, activityOpen: false });
  }

  /** Narrow layouts start with both drawers closed. */
  closeNarrow(): void {
    if (isNarrowLayout()) this.close();
  }

  openActivity(): void {
    this.update({ activityOpen: true });
  }

  beforePartyWindow(): void {
    this.partyBeforeWindow = this.state.partyOpen;
    this.update({ partyOpen: false });
  }

  afterPartyWindow(): void {
    this.update({ partyOpen: this.partyBeforeWindow });
  }

  beforeMediaWindow(): void {
    this.mediaBeforeWindow = this.state.mediaCollapsed;
    this.update({ mediaCollapsed: true });
  }

  afterMediaWindow(): void {
    this.update({ mediaCollapsed: this.mediaBeforeWindow });
  }
}

export const rails = new RailsStore();
