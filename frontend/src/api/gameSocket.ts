import { errorMessage } from "../auth/session";
import { heartbeatFrameSchema } from "../types/api";

type GameSocketOptions = {
  /** Path under /api/v1, e.g. `/games/{id}/ws`. */
  path: string;
  /** Credentials for the first message, fetched fresh for every attempt. They never go in the URL. */
  auth: () => Promise<Record<string, unknown>>;
  /** Handles a non-heartbeat frame. Return true when it confirms the connection (resets the backoff); throw to reject it. */
  onFrame: (data: unknown) => boolean;
  /** An invalid frame or a failed attempt. */
  onError: (message: string) => void;
  /** Called just before a reconnect is scheduled. */
  onRetry: () => void;
  /** Return true to stop for good after this close code. */
  onClose?: (code: number) => boolean;
  /** Return true to stop for good after this connect failure. */
  onConnectFailure?: (failure: unknown) => boolean;
  /** Receives each new socket, for pages that send frames. */
  onSocket?: (ws: WebSocket) => void;
};

/**
 * Opens a game WebSocket and keeps it alive: auth in the first message, a 10 s open and 45 s idle
 * watchdog, heartbeats skipped, and reconnects with capped, jittered backoff (at once when the browser is
 * back online). Returns a stop function.
 */
export function openGameSocket(options: GameSocketOptions): () => void {
  let stopped = false;
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  const schedule = () => {
    options.onRetry();
    retry = setTimeout(() => { void connect(); }, Math.min(1000 * 2 ** attempts++, 15000) + Math.random() * 500);
  };
  // Back online: a player's clock is running, so do not sit out the rest of the backoff.
  const online = () => {
    if (retry === undefined) return;
    clearTimeout(retry);
    void connect();
  };
  async function connect() {
    retry = undefined;
    try {
      const auth = await options.auth();
      if (stopped) return;
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/v1${options.path}`);
      socket = ws;
      options.onSocket?.(ws);
      watchdog = setTimeout(() => ws.close(), 10000);
      ws.onopen = () => ws.send(JSON.stringify({ type: "auth", ...auth }));
      ws.onmessage = event => {
        if (stopped || socket !== ws) return;
        try {
          const data: unknown = JSON.parse(String(event.data));
          clearTimeout(watchdog);
          watchdog = setTimeout(() => ws.close(), 45000);
          if (heartbeatFrameSchema.safeParse(data).success) return;
          if (options.onFrame(data)) attempts = 0;
        } catch { options.onError("Invalid server message"); ws.close(); }
      };
      ws.onclose = event => {
        clearTimeout(watchdog);
        if (stopped || options.onClose?.(event.code)) return;
        schedule();
      };
      ws.onerror = () => ws.close();
    } catch (failure: unknown) {
      if (stopped) return;
      options.onError(errorMessage(failure));
      if (!options.onConnectFailure?.(failure)) schedule();
    }
  }
  window.addEventListener("online", online);
  void connect();
  return () => { stopped = true; window.removeEventListener("online", online); clearTimeout(retry); clearTimeout(watchdog); socket?.close(); };
}
