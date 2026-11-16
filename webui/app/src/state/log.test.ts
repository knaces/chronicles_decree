import { beforeEach, describe, expect, it } from "vitest";
import {
  LOG_CAPACITY,
  clearLog,
  formatLogEntry,
  formatLogTime,
  logEntries,
  logLine,
  logVerbose,
  setLogVerbose,
} from "./log";

beforeEach(() => {
  clearLog();
  setLogVerbose(false);
});

describe("client activity log", () => {
  it("records info lines in order", () => {
    logLine("info", "http", "GET /chats 200");
    logLine("warn", "sse", "job 1 throttled");
    const entries = logEntries();
    expect(entries).toHaveLength(2);
    expect(entries[0].text).toBe("GET /chats 200");
    expect(entries[1].level).toBe("warn");
    expect(entries[0].seq).toBeLessThan(entries[1].seq);
  });

  it("drops debug lines unless verbose is on", () => {
    logLine("debug", "sse", "job 1 delta");
    expect(logEntries()).toHaveLength(0);

    setLogVerbose(true);
    expect(logVerbose()).toBe(true);
    logLine("debug", "sse", "job 1 delta");
    expect(logEntries()).toHaveLength(1);
  });

  it("keeps the ring buffer bounded", () => {
    for (let i = 0; i < LOG_CAPACITY + 5; i++) logLine("info", "http", `line ${i}`);
    const entries = logEntries();
    expect(entries).toHaveLength(LOG_CAPACITY);
    expect(entries[entries.length - 1].text).toBe(`line ${LOG_CAPACITY + 4}`);
    expect(entries[0].text).toBe("line 5");
  });

  it("carries a chat id when known", () => {
    logLine("info", "chat", "opened chat 7", 7);
    expect(logEntries()[0].chatId).toBe(7);
  });

  it("formats lines for copy", () => {
    expect(formatLogTime(new Date(2024, 0, 2, 3, 4, 5, 6).getTime())).toBe("03:04:05.006");
    logLine("error", "http", "POST /chats failed");
    const line = formatLogEntry(logEntries()[0]);
    expect(line).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3} ERROR http +POST \/chats failed$/);
  });
});
