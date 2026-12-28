import { expect, it, mock } from "bun:test";
import { RouterController } from "../packages/web/src/controllers/router-controller.js";

it("restores review tabs and filters from the hash and distinguishes external navigation", () => {
  const browser = new EventTarget();
  const location = { hash: "#/github?tab=commits&state=closed&q=cache%20key" };
  const replaceState = mock((_state: unknown, _title: string, hash: string) => {
    location.hash = hash;
  });
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: Object.assign(browser, { location, history: { state: null, replaceState } }),
  });
  try {
    const onChange = mock(() => {});
    const router = new RouterController({
      addController() {},
      removeController() {},
      requestUpdate() {},
      updateComplete: Promise.resolve(true),
    }, onChange);
    router.hostConnected();
    expect(router.section).toBe("github");
    expect(router.query.get("tab")).toBe("commits");
    expect(router.query.get("state")).toBe("closed");
    expect(router.query.get("q")).toBe("cache key");
    router.setQuery(new URLSearchParams({ tab: "comments" }), false);
    browser.dispatchEvent(new Event("hashchange"));
    expect(onChange).not.toHaveBeenCalled();
    router.setQuery(new URLSearchParams({ q: "new query" }), true);
    expect(replaceState).toHaveBeenCalledWith(null, "", "#/github?q=new+query");
    location.hash = "#/github?tab=commits&state=closed";
    browser.dispatchEvent(new Event("hashchange"));
    expect(onChange).toHaveBeenCalledWith("github");
    expect(router.query.get("state")).toBe("closed");
    router.hostDisconnected();
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
