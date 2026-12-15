// @vitest-environment happy-dom
// Job card (ui-composer-jobs.md C-14; ui-design-spec.md 3.7; section 11 Phase 2
// rows `job-card-presentation-state`, `job-no-retry-action`,
// `job-thumbnail-from-image-view`).

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { fakeJobView } from "../test/job-fixtures";
import { JobCard } from "./job-card";
import type { JobCardProps } from "./job-card";
import { toJobRecord } from "./job-types";
import type { JobRecord } from "./job-types";

const media = vi.hoisted(() => ({
  openMediaLightbox: vi.fn(),
  openMediaThumbnail: vi.fn(),
  openMediaInspector: vi.fn(),
}));

vi.mock("../media/media-facade", () => ({
  openMediaLightbox: media.openMediaLightbox,
  openMediaThumbnail: media.openMediaThumbnail,
  openMediaInspector: media.openMediaInspector,
}));

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

function record(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    ...toJobRecord(fakeJobView({ started_at: 1_700_000_000 })),
    ...overrides,
  };
}

async function renderCard(
  job: JobRecord,
  props: Partial<Omit<JobCardProps, "record">> = {},
  width?: number,
): Promise<Mounted> {
  const container = document.createElement("div");
  if (width !== undefined) container.style.width = `${width}px`;
  document.body.appendChild(container);
  const root = createRoot(container);
  const full: Omit<JobCardProps, "record"> = {
    onOpen: vi.fn(),
    onCancel: vi.fn(),
    onDismiss: vi.fn(),
    ...props,
  };
  await act(async () => {
    root.render(
      <MantineProvider>
        <JobCard record={job} {...full} />
      </MantineProvider>,
    );
  });
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function card(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-ui-surface="job-card"]');
}

function actions(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-job-action]")).map(
    (node) => node.getAttribute("data-job-action") ?? "",
  );
}

/** Menu items live in the portal, so they are read from `document.body`. */
function menuItems(): string[] {
  return Array.from(
    document.body.querySelectorAll<HTMLElement>('[role="menuitem"][data-job-action]'),
  ).map((node) => node.getAttribute("data-job-action") ?? "");
}

async function openMenu(container: HTMLElement): Promise<void> {
  const trigger = container.querySelector<HTMLElement>('[data-job-action="overflow"]');
  await act(async () => {
    trigger?.click();
  });
}

describe("JobCard presentation state", () => {
  it("maps stored phases to the six presentation labels (job-card-presentation-state)", async () => {
    const cases: [JobRecord, string][] = [
      [record({ phase: "queued" }), "queued"],
      [record({ phase: "running" }), "running"],
      [record({ phase: "running", retryAfter: 12 }), "paused"],
      [record({ phase: "queued", networkIssue: true }), "paused"],
      [record({ phase: "done" }), "done"],
      [record({ phase: "error", error: "provider lost" }), "failed"],
      [record({ phase: "cancelled" }), "cancelled"],
    ];
    for (const [job, expected] of cases) {
      const view = await renderCard(job);
      try {
        expect(card(view.container)?.getAttribute("data-ui-state")).toBe(expected);
        expect(view.container.querySelector(`[data-job-status="${expected}"]`)).not.toBeNull();
      } finally {
        await view.unmount();
      }
    }
  });

  it("renders a throttled retry window as a label, not a button", async () => {
    const view = await renderCard(record({ phase: "running", retryAfter: 12 }));
    try {
      const label = view.container.querySelector("[data-job-retry-in]");
      expect(label?.textContent).toContain("Retry in 12s");
      expect(label?.tagName).not.toBe("BUTTON");
    } finally {
      await view.unmount();
    }
  });

  it("shows queue position, attempt count, and live excerpt", async () => {
    const view = await renderCard(
      record({ phase: "running", attempt: 2, maxAttempts: 4, liveText: "the wind rose" }),
    );
    try {
      expect(view.container.querySelector("[data-job-excerpt]")?.textContent).toBe("the wind rose");
      expect(view.container.querySelector("[data-job-attempt]")?.textContent).toContain("Attempt 2/4");
      expect(view.container.querySelector("[data-job-progress]")).not.toBeNull();
    } finally {
      await view.unmount();
    }

    const queued = await renderCard(record({ phase: "queued", queuePosition: 2 }));
    try {
      expect(queued.container.querySelector("[data-job-queue]")?.textContent).toContain("Queued #2");
    } finally {
      await queued.unmount();
    }
  });
});

describe("JobCard compact (R-17)", () => {
  it("keeps the status vocabulary and actions while hiding the full-card details", async () => {
    const view = await renderCard(
      record({
        phase: "queued",
        queuePosition: 2,
        subtitle: "Write the letter",
        liveText: "a draft",
      }),
      { compact: true },
    );
    try {
      const surface = card(view.container);
      expect(surface?.getAttribute("data-ui-compact")).toBe("true");
      expect(surface?.getAttribute("data-ui-state")).toBe("queued");
      // This expectation used to list the inline stop/open row inside the card,
      // which is the 150-170 px group that overflowed a 220 px rail; the card
      // now exposes only the kebab and carries the rest as menu items.
      expect(actions(view.container)).toEqual(["overflow"]);
      await openMenu(view.container);
      expect(menuItems()).toEqual(["stop", "open", "copy-id"]);
      // The prompt excerpt stays (it distinguishes two queued replies); the live
      // draft, elapsed metadata, and progress are the full-card affordances.
      expect(view.container.querySelector("[data-job-subtitle]")?.textContent).toContain(
        "Write the letter",
      );
      expect(view.container.querySelector("[data-job-excerpt]")).toBeNull();
      expect(view.container.querySelector("[data-job-thumbnail]")).toBeNull();
      expect(view.container.querySelector("[data-job-icon]")).toBeNull();
      expect(view.container.querySelector("[data-job-queue]")?.textContent).toContain("Queued #2");
    } finally {
      await view.unmount();
    }
  });

  it("renders one kebab button and no inline action row at 220 px", async () => {
    const view = await renderCard(record({ phase: "running" }), { compact: true }, 220);
    try {
      // Structure only: happy-dom drops `clamp()`, so width is never measured.
      expect(view.container.querySelectorAll('[data-ui-surface="job-card"] button')).toHaveLength(1);
      expect(view.container.querySelector('[data-job-action="overflow"]')).not.toBeNull();
      for (const id of ["stop", "regenerate", "open", "dismiss"]) {
        expect(view.container.querySelector(`[data-job-action="${id}"]`)).toBeNull();
      }
    } finally {
      await view.unmount();
    }
  });

  it("exposes the terminal and image actions through the same kebab markers", async () => {
    const terminal = await renderCard(record({ phase: "done" }), { compact: true });
    try {
      await openMenu(terminal.container);
      expect(menuItems()).toEqual(["open", "dismiss", "copy-id"]);
    } finally {
      await terminal.unmount();
    }

    const image = await renderCard(
      record({ kind: "image", phase: "done", chatId: 1, imageId: 7 }),
      {
        compact: true,
        onRegenerate: vi.fn(),
      },
    );
    try {
      await openMenu(image.container);
      expect(menuItems()).toEqual(["regenerate", "open", "dismiss", "copy-id"]);
    } finally {
      await image.unmount();
    }
  });

  it("dispatches Stop from a kebab item", async () => {
    const onCancel = vi.fn();
    const view = await renderCard(record({ phase: "running" }), { compact: true, onCancel });
    try {
      await openMenu(view.container);
      const stop = document.body.querySelector<HTMLElement>(
        '[role="menuitem"][data-job-action="stop"]',
      );
      await act(async () => {
        stop?.click();
      });
      expect(onCancel).toHaveBeenCalledWith("job_0a1b2c3d");
    } finally {
      await view.unmount();
    }
  });

  it("keeps the inline row on a non-compact card and shares the same markers", async () => {
    const view = await renderCard(record({ phase: "done" }));
    try {
      expect(actions(view.container)).toEqual(["open", "dismiss", "overflow"]);
      // The kebab stays the copy-id overflow off the compact path.
      await openMenu(view.container);
      expect(menuItems()).toEqual(["copy-id"]);
    } finally {
      await view.unmount();
    }
  });
});

describe("JobCard actions", () => {
  it("offers Stop and never Dismiss on a live card", async () => {
    const onCancel = vi.fn();
    const view = await renderCard(record({ phase: "running" }), { onCancel });
    try {
      expect(actions(view.container)).toEqual(["stop", "open", "overflow"]);
      await act(async () => {
        view.container.querySelector<HTMLElement>('[data-job-action="stop"]')?.click();
      });
      expect(onCancel).toHaveBeenCalledWith("job_0a1b2c3d");
    } finally {
      await view.unmount();
    }
  });

  it("disables Stop with a visible reason when offline", async () => {
    const onCancel = vi.fn();
    const view = await renderCard(record({ phase: "running" }), {
      onCancel,
      cancelDisabledReason: "Offline: Stop is disabled until you reconnect.",
    });
    try {
      const stop = view.container.querySelector<HTMLButtonElement>('[data-job-action="stop"]');
      expect(stop?.disabled).toBe(true);
      expect(view.container.querySelector("[data-job-cancel-reason]")?.textContent).toContain(
        "Offline",
      );
      await act(async () => {
        stop?.click();
      });
      expect(onCancel).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("disables the compact kebab Stop with the same visible reason", async () => {
    const onCancel = vi.fn();
    const view = await renderCard(record({ phase: "running" }), {
      compact: true,
      onCancel,
      cancelDisabledReason: "Offline: Stop is disabled until you reconnect.",
    });
    try {
      expect(view.container.querySelector("[data-job-cancel-reason]")?.textContent).toContain(
        "Offline",
      );
      await openMenu(view.container);
      const stop = document.body.querySelector<HTMLElement>(
        '[role="menuitem"][data-job-action="stop"]',
      );
      expect(stop).not.toBeNull();
      await act(async () => {
        stop?.click();
      });
      expect(onCancel).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("offers Dismiss and never Stop on a terminal card", async () => {
    const onDismiss = vi.fn();
    const view = await renderCard(record({ phase: "done" }), { onDismiss });
    try {
      expect(actions(view.container)).not.toContain("stop");
      expect(actions(view.container)).toContain("dismiss");
      await act(async () => {
        view.container.querySelector<HTMLElement>('[data-job-action="dismiss"]')?.click();
      });
      expect(onDismiss).toHaveBeenCalledWith("job_0a1b2c3d");
    } finally {
      await view.unmount();
    }
  });

  it("has no job-level Retry; image cards add Regenerate only (job-no-retry-action)", async () => {
    const text = await renderCard(record({ phase: "error", error: "provider lost" }), {
      onRegenerate: vi.fn(),
    });
    try {
      expect(actions(text.container)).toEqual(["open", "dismiss", "overflow"]);
      const buttons = Array.from(text.container.querySelectorAll("button")).map((node) =>
        (node.textContent ?? "").trim(),
      );
      expect(buttons.some((label) => /^retry/i.test(label))).toBe(false);
    } finally {
      await text.unmount();
    }

    const image = await renderCard(
      record({ kind: "image", phase: "done", chatId: 1, imageId: 7 }),
      {
        onRegenerate: vi.fn(),
      },
    );
    try {
      expect(actions(image.container)).toContain("regenerate");
      expect(actions(image.container)).not.toContain("stop");
    } finally {
      await image.unmount();
    }
  });

  it("gates Regenerate on terminal image kinds carrying chat and image ids", async () => {
    const cases: [Partial<JobRecord>, boolean][] = [
      [{ kind: "image", phase: "done", chatId: 1, imageId: 7 }, true],
      [{ kind: "image", phase: "error", chatId: 1, imageId: 7 }, true],
      [{ kind: "entity_image", phase: "done", chatId: 1, imageId: 7 }, true],
      [{ kind: "entity_image", phase: "done", chatId: null, imageId: 7 }, false],
      [{ kind: "image", phase: "done", chatId: 1, imageId: undefined }, false],
      [{ kind: "image", phase: "done", chatId: 1, imageId: 0 }, false],
      [{ kind: "image", phase: "done", chatId: null, imageId: 7 }, false],
      [{ kind: "image", phase: "running", chatId: 1, imageId: 7 }, false],
      [{ kind: "reply", phase: "done", chatId: 1, imageId: 7 }, false],
    ];
    for (const [overrides, expected] of cases) {
      const view = await renderCard(record(overrides), { onRegenerate: vi.fn() });
      try {
        const has = view.container.querySelector('[data-job-action="regenerate"]') !== null;
        expect(has, JSON.stringify(overrides)).toBe(expected);
      } finally {
        await view.unmount();
      }
    }

    const onRegenerate = vi.fn();
    const view = await renderCard(
      record({ kind: "image", phase: "error", chatId: 1, imageId: 7 }),
      { onRegenerate },
    );
    try {
      await act(async () => {
        view.container.querySelector<HTMLElement>('[data-job-action="regenerate"]')?.click();
      });
      expect(onRegenerate).toHaveBeenCalledWith("job_0a1b2c3d");
    } finally {
      await view.unmount();
    }
  });
});

describe("JobCard copy", () => {
  it("copies the job id once through the Mantine CopyButton", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const view = await renderCard(record({ phase: "done" }));
    try {
      const overflow = view.container.querySelector<HTMLElement>(
        '[data-job-action="overflow"]',
      );
      await act(async () => {
        overflow?.click();
      });
      const item = document.body.querySelector<HTMLElement>(
        '[data-job-action="copy-id"]',
      );
      expect(item).not.toBeNull();
      expect(item?.getAttribute("aria-label")).toBe("Copy job id");
      expect(item?.textContent).toContain("Copy job id");
      expect(item?.getAttribute("data-ui-copy")).toBe("idle");
      await act(async () => {
        item?.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith("job_0a1b2c3d");
      // The "Copied" affordance is the Mantine `CopyButton` state, not local.
      expect(item?.getAttribute("data-ui-copy")).toBe("copied");
      expect(item?.textContent).toContain("Copied");
      expect(item?.querySelector("svg")?.getAttribute("class")).toContain(
        "tabler-icon-check",
      );
    } finally {
      await view.unmount();
    }
  });
});

describe("JobCard media", () => {
  it("uses the image view url as a 40px leading thumbnail (job-thumbnail-from-image-view)", async () => {
    const view = await renderCard(
      record({
        kind: "image",
        phase: "done",
        thumbnailUrl: "https://img.test/one.png",
      }),
    );
    try {
      const leading = view.container.querySelector("[data-job-thumbnail]");
      expect(leading).not.toBeNull();
      // Mantine 9 `Image` renders one `<img>` root; props land on it.
      expect(leading?.tagName).toBe("IMG");
      expect(leading?.getAttribute("src")).toBe("https://img.test/one.png");
      // Mantine scales `w={40}` to 2.5rem; the leading slot pins the 40px box.
      expect(leading?.getAttribute("style")).toContain("2.5rem");
      expect(leading?.parentElement?.getAttribute("style")).toContain("40px");
    } finally {
      await view.unmount();
    }
  });

  it("falls back to the status icon when no thumbnail exists", async () => {
    const view = await renderCard(record({ kind: "image", phase: "queued" }));
    try {
      expect(view.container.querySelector("[data-job-thumbnail]")).toBeNull();
      expect(view.container.querySelector("[data-job-icon]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("opens the thumbnail through the media facade and renders no viewer", async () => {
    const view = await renderCard(
      record({
        kind: "image",
        phase: "done",
        thumbnailUrl: "/chats/1/images/9",
      }),
    );
    try {
      const open = view.container.querySelector<HTMLButtonElement>("[data-job-thumbnail-open]");
      expect(open).not.toBeNull();
      await act(async () => {
        open?.click();
      });
      expect(media.openMediaThumbnail).toHaveBeenCalledTimes(1);
      expect(media.openMediaThumbnail).toHaveBeenCalledWith("/chats/1/images/9");
      expect(media.openMediaLightbox).not.toHaveBeenCalled();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.querySelector("[data-media-inspector]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("offers no thumbnail click when the record has no image", async () => {
    const view = await renderCard(record({ kind: "reply", phase: "done" }));
    try {
      expect(view.container.querySelector("[data-job-thumbnail-open]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
