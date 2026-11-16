import { afterEach, describe, expect, it } from "vitest";
import "./login-screen";
import type { LoginScreen } from "./login-screen";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("login screen", () => {
  it("emits setup with the chosen mode", async () => {
    const el = document.createElement("login-screen") as LoginScreen;
    el.setup = true;
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    let detail: { username: string; password: string; mode: string } | undefined;
    el.addEventListener("setup", (e) => (detail = (e as CustomEvent).detail));

    const username = root.querySelector('input[name="username"]') as HTMLInputElement;
    const password = root.querySelector('input[name="password"]') as HTMLInputElement;
    username.value = "admin";
    username.dispatchEvent(new Event("input", { bubbles: true }));
    password.value = "password123";
    password.dispatchEvent(new Event("input", { bubbles: true }));
    const multi = root.querySelector('input[value="multi"]') as HTMLInputElement;
    multi.click();
    root.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    expect(detail).toEqual({ username: "admin", password: "password123", mode: "multi" });
  });

  it("allows a blank password in single-user setup", async () => {
    const el = document.createElement("login-screen") as LoginScreen;
    el.setup = true;
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    let detail: { username: string; password: string; mode: string } | undefined;
    el.addEventListener("setup", (e) => (detail = (e as CustomEvent).detail));
    const username = root.querySelector('input[name="username"]') as HTMLInputElement;
    username.value = "local";
    username.dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(detail).toEqual({ username: "local", password: "", mode: "single" });
  });

  it("accepts an invite and requires a password", async () => {
    const el = document.createElement("login-screen") as LoginScreen;
    el.invite = { username: "invitee", role: "user", expires_at: 0 };
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    let detail: { password: string } | undefined;
    el.addEventListener("accept-invite", (e) => (detail = (e as CustomEvent).detail));
    const password = root.querySelector('input[name="password"]') as HTMLInputElement;
    password.value = "password123";
    password.dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(detail?.password).toBe("password123");
    expect(root.textContent).toContain("invitee");
  });

  it("emits login rather than setup", async () => {
    const el = document.createElement("login-screen") as LoginScreen;
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    let loggedIn = false;
    el.addEventListener("login", () => (loggedIn = true));
    (root.querySelector('input[name="username"]') as HTMLInputElement).value = "bob";
    (root.querySelector('input[name="username"]') as HTMLInputElement).dispatchEvent(new Event("input", { bubbles: true }));
    (root.querySelector('input[name="password"]') as HTMLInputElement).value = "password123";
    (root.querySelector('input[name="password"]') as HTMLInputElement).dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(loggedIn).toBe(true);
  });
});
