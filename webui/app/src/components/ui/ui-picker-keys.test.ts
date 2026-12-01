// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import {
  handlePickerKeydown,
  type PickerKeyContext,
} from "./ui-picker-keys";
import type { PickerKey, PickerOption } from "./ui-picker-state";

interface FakeState {
  open: boolean;
  query: string;
  navigated: boolean;
  active: number;
  values: PickerKey[];
  filtered: PickerOption[];
  suggestions: PickerOption[];
}

type FakeOptions = Partial<FakeState> & { multiple?: boolean; create?: boolean };

function makeContext(options: FakeOptions = {}) {
  const state: FakeState = {
    open: false,
    query: "",
    navigated: false,
    active: -1,
    values: [],
    filtered: [],
    suggestions: [],
    ...options,
  };
  const calls: string[] = [];
  const ctx: PickerKeyContext = {
    multiple: options.multiple ?? false,
    create: options.create ?? false,
    isOpen: () => state.open,
    query: () => state.query,
    isNavigated: () => state.navigated,
    activeIndex: () => state.active,
    values: () => state.values,
    filteredOptions: () => state.filtered,
    suggestionOptions: () => state.suggestions,
    openMenu: (preserveQuery) => {
      calls.push(`open:${preserveQuery === true}`);
      state.open = true;
    },
    closeMenu: (restoreFocus) => {
      calls.push(`close:${restoreFocus === true}`);
      state.open = false;
    },
    choose: (option) => calls.push(`choose:${String(option.key)}`),
    commit: () => calls.push("commit"),
    removeValue: (key) => {
      calls.push(`remove:${String(key)}`);
      state.values = state.values.filter(
        (item) => String(item).toLowerCase() !== String(key).toLowerCase(),
      );
    },
    moveActive: (delta) => calls.push(`move:${delta}`),
    setActive: (index) => {
      calls.push(`active:${index}`);
      state.active = index;
    },
    setNavigated: (navigated) => {
      calls.push(`navigated:${navigated}`);
      state.navigated = navigated;
    },
    setQuery: (query) => {
      calls.push(`query:${query}`);
      state.query = query;
    },
  };
  return { ctx, state, calls };
}

function send(target: EventTarget, key: string, ctx: PickerKeyContext): KeyboardEvent {
  let captured!: KeyboardEvent;
  const listener = (event: Event) => {
    captured = event as KeyboardEvent;
    handlePickerKeydown(captured, ctx);
  };
  target.addEventListener("keydown", listener);
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
  target.removeEventListener("keydown", listener);
  return captured;
}

const choices: PickerOption[] = [
  { key: "alpha", label: "Alpha" },
  { key: "beta", label: "Beta" },
  { key: "gamma", label: "Gamma" },
];

afterEach(() => {
  document.body.innerHTML = "";
});

describe("picker single keys", () => {
  it("opens a closed picker from the combobox open keys", () => {
    for (const key of ["Enter", " ", "ArrowDown", "ArrowUp"]) {
      const { ctx, calls } = makeContext();
      const event = send(document.body, key, ctx);
      expect(event.defaultPrevented).toBe(true);
      expect(calls).toEqual(["open:false"]);
    }
  });

  it("ignores unrelated keys while closed", () => {
    const { ctx, calls } = makeContext();
    const event = send(document.body, "a", ctx);
    expect(event.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
  });

  it("closes on Escape and restores focus unless create is active", () => {
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    outer.appendChild(inner);
    document.body.appendChild(outer);
    let bubbled = 0;
    outer.addEventListener("keydown", () => bubbled++);

    const plain = makeContext({ open: true });
    inner.addEventListener("keydown", (event) =>
      handlePickerKeydown(event as KeyboardEvent, plain.ctx),
    );
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    inner.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(bubbled).toBe(0);
    expect(plain.calls).toEqual(["close:true"]);

    const editable = makeContext({ open: true, create: true });
    const second = send(inner, "Escape", editable.ctx);
    expect(second.defaultPrevented).toBe(true);
    expect(editable.calls).toEqual(["close:false"]);
  });

  it("moves the active row with the arrow keys", () => {
    const down = makeContext({ open: true, filtered: choices, active: 0 });
    send(document.body, "ArrowDown", down.ctx);
    expect(down.calls).toEqual(["move:1"]);

    const up = makeContext({ open: true, filtered: choices, active: 1 });
    send(document.body, "ArrowUp", up.ctx);
    expect(up.calls).toEqual(["move:-1"]);
  });

  it("chooses the active option, falling back to the first enabled row", () => {
    const active = makeContext({ open: true, filtered: choices, active: 1 });
    send(document.body, "Enter", active.ctx);
    expect(active.calls).toEqual(["choose:beta"]);

    const fallback = makeContext({
      open: true,
      active: -1,
      filtered: [
        { key: "disabled", label: "Disabled", disabled: true },
        { key: "first", label: "First" },
      ],
    });
    send(document.body, "Enter", fallback.ctx);
    expect(fallback.calls).toEqual(["choose:first"]);
  });

  it("closes create Enter for a typed value until the user navigates", () => {
    const typed = makeContext({ open: true, create: true, query: "custom" });
    send(document.body, "Enter", typed.ctx);
    expect(typed.calls).toEqual(["close:false"]);

    const navigated = makeContext({
      open: true,
      create: true,
      query: "custom",
      navigated: true,
      active: 1,
      filtered: choices,
    });
    send(document.body, "Enter", navigated.ctx);
    expect(navigated.calls).toEqual(["choose:beta"]);
  });

  it("closes on Tab only in create mode", () => {
    const create = makeContext({ open: true, create: true });
    const event = send(document.body, "Tab", create.ctx);
    expect(event.defaultPrevented).toBe(false);
    expect(create.calls).toEqual(["close:false"]);

    const plain = makeContext({ open: true });
    send(document.body, "Tab", plain.ctx);
    expect(plain.calls).toEqual([]);
  });

  it("jumps to the first and last enabled rows with Home/End", () => {
    const options: PickerOption[] = [
      { key: "disabled", label: "Disabled", disabled: true },
      { key: "first", label: "First" },
      { key: "middle", label: "Middle" },
      { key: "last", label: "Last" },
      { key: "disabled-2", label: "Disabled 2", disabled: true },
    ];
    const home = makeContext({ open: true, filtered: options });
    send(document.body, "Home", home.ctx);
    expect(home.calls).toEqual(["active:1", "navigated:true"]);

    const end = makeContext({ open: true, filtered: options });
    send(document.body, "End", end.ctx);
    expect(end.calls).toEqual(["active:3", "navigated:true"]);
  });

  it("leaves Home/End to the search input", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    const { ctx, calls } = makeContext({ open: true, filtered: choices });
    const event = send(input, "Home", ctx);
    expect(event.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
  });

  it("ignores keys that originate on the action button", () => {
    const action = document.createElement("button");
    action.className = "action";
    document.body.appendChild(action);
    const { ctx, calls } = makeContext({ open: true, filtered: choices });
    const event = send(action, "ArrowDown", ctx);
    expect(event.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("picker multiple keys", () => {
  it("opens suggestions and moves the active row with the arrow keys", () => {
    const { ctx, calls } = makeContext({
      multiple: true,
      open: false,
      active: 0,
      suggestions: choices,
    });
    send(document.body, "ArrowDown", ctx);
    expect(calls).toEqual(["open:true", "active:1"]);

    const up = makeContext({
      multiple: true,
      open: true,
      active: 1,
      suggestions: choices,
    });
    send(document.body, "ArrowUp", up.ctx);
    expect(up.calls).toEqual(["active:0"]);
  });

  it("does nothing when there are no suggestions", () => {
    const { ctx, calls } = makeContext({ multiple: true });
    const event = send(document.body, "ArrowDown", ctx);
    expect(event.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
  });

  it("jumps to the first and last enabled suggestions", () => {
    const options: PickerOption[] = [
      { key: "disabled", label: "Disabled", disabled: true },
      { key: "first", label: "First" },
      { key: "last", label: "Last" },
      { key: "disabled-2", label: "Disabled 2", disabled: true },
    ];
    const home = makeContext({ multiple: true, suggestions: options });
    send(document.body, "Home", home.ctx);
    expect(home.calls).toEqual(["open:true", "active:1"]);

    const end = makeContext({ multiple: true, suggestions: options });
    send(document.body, "End", end.ctx);
    expect(end.calls).toEqual(["open:true", "active:2"]);
  });

  it("chooses an active suggestion or commits the query", () => {
    const choose = makeContext({
      multiple: true,
      open: true,
      active: 1,
      suggestions: choices,
    });
    send(document.body, "Enter", choose.ctx);
    expect(choose.calls).toEqual(["choose:beta"]);

    const commit = makeContext({
      multiple: true,
      open: false,
      active: 1,
      suggestions: choices,
    });
    send(document.body, "Enter", commit.ctx);
    expect(commit.calls).toEqual(["commit"]);

    const disabled = makeContext({
      multiple: true,
      open: true,
      active: 0,
      suggestions: [{ key: "disabled", label: "Disabled", disabled: true }],
    });
    send(document.body, "Enter", disabled.ctx);
    expect(disabled.calls).toEqual(["commit"]);
  });

  it("commits on comma and removes the last chip on empty Backspace", () => {
    const comma = makeContext({ multiple: true, query: "alpha" });
    const commaEvent = send(document.body, ",", comma.ctx);
    expect(commaEvent.defaultPrevented).toBe(true);
    expect(comma.calls).toEqual(["commit"]);

    const backspace = makeContext({
      multiple: true,
      query: "",
      values: ["alpha", "beta"],
    });
    const backspaceEvent = send(document.body, "Backspace", backspace.ctx);
    expect(backspaceEvent.defaultPrevented).toBe(true);
    expect(backspace.calls).toEqual(["remove:beta"]);
    expect(backspace.state.values).toEqual(["alpha"]);

    const typed = makeContext({
      multiple: true,
      query: "be",
      values: ["alpha"],
    });
    const typedEvent = send(document.body, "Backspace", typed.ctx);
    expect(typedEvent.defaultPrevented).toBe(false);
    expect(typed.calls).toEqual([]);
  });

  it("closes an open menu on Escape but lets a closed picker bubble", () => {
    const open = makeContext({ multiple: true, open: true });
    const openEvent = send(document.body, "Escape", open.ctx);
    expect(openEvent.defaultPrevented).toBe(true);
    expect(open.calls).toEqual(["close:false", "query:"]);

    const outer = document.createElement("div");
    const inner = document.createElement("div");
    outer.appendChild(inner);
    document.body.appendChild(outer);
    let bubbled = 0;
    outer.addEventListener("keydown", () => bubbled++);
    const closed = makeContext({ multiple: true, open: false });
    inner.addEventListener("keydown", (event) =>
      handlePickerKeydown(event as KeyboardEvent, closed.ctx),
    );
    const closedEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    inner.dispatchEvent(closedEvent);
    expect(closedEvent.defaultPrevented).toBe(false);
    expect(bubbled).toBe(1);
    expect(closed.calls).toEqual(["query:"]);
  });
});
