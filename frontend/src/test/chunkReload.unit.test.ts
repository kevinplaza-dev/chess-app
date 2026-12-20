import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mayReloadForNewBuild } from "../chunkReload";

beforeEach(() => { sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

it("allows one reload per build, so a chunk missing from the new build cannot loop", () => {
  expect(mayReloadForNewBuild("chunk-reload:build-a")).toBe(true);
  expect(mayReloadForNewBuild("chunk-reload:build-a")).toBe(false);
  expect(mayReloadForNewBuild("chunk-reload:build-b")).toBe(true);
});

it("does not reload while offline, which would only show the browser's offline page", () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  expect(mayReloadForNewBuild("chunk-reload:build-a")).toBe(false);
  expect(sessionStorage.getItem("chunk-reload:build-a")).toBeNull();
});

it("does not reload or throw when storage is blocked", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
  expect(mayReloadForNewBuild("chunk-reload:build-a")).toBe(false);
});
