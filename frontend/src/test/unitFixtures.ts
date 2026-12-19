import { vi } from "vitest";

/** A promise with its resolve/reject handles, for responses a test releases by hand. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

/**
 * WebSocket double for the socket helper: `close()` fires `onclose` like a real socket does,
 * and `open()` / `message()` / `serverClose()` drive the server side.
 */
export class ControlledSocket {
  static instances: ControlledSocket[] = [];
  readonly sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public readonly url: string) { ControlledSocket.instances.push(this); }
  send(value: string): void { this.sent.push(value); }
  close(code = 1006): void {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.({ code });
  }
  open(): void { this.onopen?.(); }
  message(data: unknown): void { this.onmessage?.({ data: typeof data === "string" ? data : JSON.stringify(data) }); }
  serverClose(code: number): void { this.close(code); }
  frames(): unknown[] { return this.sent.map(value => JSON.parse(value) as unknown); }
  static latest(): ControlledSocket {
    const socket = ControlledSocket.instances.at(-1);
    if (!socket) throw new Error("No socket was opened");
    return socket;
  }
  static reset(): void { ControlledSocket.instances = []; }
}

/** jsdom has no <dialog> modal support: make showModal/close toggle the open attribute. */
export function installDialogPolyfill(): void {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
}

/** Pointer events for drag tests (jsdom lacks PointerEvent and pointer capture). */
export function installPointerPolyfill(): void {
  window.PointerEvent = MouseEvent as typeof PointerEvent;
  HTMLElement.prototype.setPointerCapture = vi.fn();
}

/** localStorage whose reads and writes throw, as in some private modes. */
export function blockStorage(): void {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "QuotaExceededError"); });
}
