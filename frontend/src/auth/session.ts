import type { z } from "zod";
import { authenticate, signOut } from "../api/auth";
import { ApiError, InvalidResponseError, request } from "../api/client";
import { userSchema } from "../types/api";
import type { AuthResponse, LoginInput, RegisterInput, User } from "../types/api";

/** `waking`: the session check is still trying a server that does not answer. */
type AuthState = { waking?: true } & (
  | { status: "authenticated"; user: User; error: null }
  | { status: "loading" | "anonymous"; user: null; error: null }
  | { status: "error"; user: null; error: string }
);

/** Refresh an access token this long before it expires. */
const REFRESH_SKEW_MS = 15_000;
/** The free host sleeps when idle and needs up to about a minute to start, so the session check keeps trying that long. */
const WAKE_LIMIT_MS = 60_000;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 5_000;

/** No answer, or a gateway without a running API behind it: worth asking again. */
const notAnswering = (error: unknown): boolean => error instanceof ApiError
  && !(error instanceof InvalidResponseError) && [0, 502, 503, 504].includes(error.status);

export class AuthSession {
  private state: AuthState = { status: "loading", user: null, error: null };
  private accessToken: string | null = null;
  private expiresAt = 0;
  private revision = 0;
  private pendingRefresh: { revision: number; promise: Promise<AuthResponse> } | null = null;
  private listeners = new Set<() => void>();
  private channel: BroadcastChannel | null = null;
  private consumers = 0;

  getSnapshot = (): AuthState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(state: AuthState): void {
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }

  private ensureCurrent(revision: number): void {
    if (revision !== this.revision) throw new ApiError(409, "Your session changed. Try again.");
  }

  private accept(response: AuthResponse): void {
    this.accessToken = response.access_token;
    this.expiresAt = Date.now() + response.expires_in * 1000;
    this.update({ status: "authenticated", user: response.user, error: null });
  }

  private clear(status: "anonymous" | "loading" = "anonymous"): void {
    this.accessToken = null;
    this.expiresAt = 0;
    this.update({ status, user: null, error: null });
  }

  private refresh(): Promise<AuthResponse> {
    const revision = this.revision;
    if (this.pendingRefresh?.revision === revision) return this.pendingRefresh.promise;
    const promise = authenticate("refresh").then((response) => {
      this.ensureCurrent(revision);
      this.accept(response);
      return response;
    }).finally(() => {
      if (this.pendingRefresh?.promise === promise) this.pendingRefresh = null;
    });
    this.pendingRefresh = { revision, promise };
    return promise;
  }

  restore = async (): Promise<void> => {
    const revision = this.revision;
    if (this.state.status === "error") this.clear("loading");
    const giveUpAt = Date.now() + WAKE_LIMIT_MS;
    for (let wait = FIRST_RETRY_MS; ; wait = Math.min(2 * wait, MAX_RETRY_MS)) {
      try {
        await this.refresh();
        return;
      } catch (error: unknown) {
        if (revision !== this.revision) return;
        if (!notAnswering(error) || Date.now() + wait > giveUpAt) {
          this.clear();
          if (!(error instanceof ApiError && error.status === 401)) {
            this.update({ status: "error", user: null, error: errorMessage(error) });
          }
          return;
        }
      }
      this.update({ status: "loading", user: null, error: null, waking: true });
      await new Promise((resolve) => setTimeout(resolve, wait));
      // Signed in, signed out or settled by another caller in the meantime.
      if (revision !== this.revision || this.state.status !== "loading") return;
    }
  };

  private async signIn(action: "login" | "register", input: LoginInput | RegisterInput): Promise<void> {
    const revision = ++this.revision;
    const response = await authenticate(action, input);
    this.ensureCurrent(revision);
    this.accept(response);
    this.channel?.postMessage({ type: "changed" });
  }

  login = (input: LoginInput): Promise<void> => this.signIn("login", input);
  register = (input: RegisterInput): Promise<void> => this.signIn("register", input);

  logout = async (): Promise<void> => {
    const revision = ++this.revision;
    await signOut();
    this.ensureCurrent(revision);
    this.clear();
    // Other tabs re-read the shared cookie, including a newer login if one won the race.
    this.channel?.postMessage({ type: "changed" });
  };

  async reloadUser(): Promise<void> {
    const revision = this.revision;
    const user = await this.authorized("/auth/me", userSchema);
    this.ensureCurrent(revision);
    if (this.state.user?.id === user.id) this.update({ status: "authenticated", user, error: null });
  }

  deleteOnExit(path: string, userId: string): void {
    const token = this.accessToken;
    if (!token || this.state.user?.id !== userId) return;
    // Dispatch before pagehide returns. Refreshing or waiting for a response
    // would depend on the page staying alive.
    void fetch(`/api/v1${path}`, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { Authorization: `Bearer ${token}` },
      keepalive: true,
    }).catch(() => { /* The search lease expires if the request is lost. */ });
  }

  /** The in-memory access token, refreshed first when it is about to expire. */
  async accessTokenNow(): Promise<string> {
    const revision = this.revision;
    try {
      if (!this.accessToken || this.expiresAt - Date.now() < REFRESH_SKEW_MS) await this.refresh();
    } catch (error: unknown) {
      if (revision === this.revision && error instanceof ApiError && error.status === 401) this.clear();
      throw error;
    }
    this.ensureCurrent(revision);
    return this.currentToken();
  }

  /** The token as it stands now. A concurrent request may have cleared it: fail here, never send an empty Bearer. */
  private currentToken(): string {
    if (!this.accessToken) throw new ApiError(401, "Sign in again.");
    return this.accessToken;
  }

  async authorized<T>(path: string, schema: z.ZodType<T>, options: RequestInit = {}): Promise<T> {
    const revision = this.revision;
    const send = (token: string): Promise<T> => {
      this.ensureCurrent(revision);
      const headers = new Headers(options.headers);
      headers.set("Authorization", `Bearer ${token}`);
      return request(path, schema, { ...options, headers });
    };
    try {
      const sentToken = await this.accessTokenNow();
      let result: T;
      try {
        result = await send(sentToken);
      } catch (error: unknown) {
        this.ensureCurrent(revision);
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        // A late 401 may refer to a token another request has already replaced.
        if (this.accessToken === sentToken) await this.refresh();
        result = await send(this.currentToken());
      }
      this.ensureCurrent(revision);
      return result;
    } catch (error: unknown) {
      if (revision === this.revision && error instanceof ApiError && error.status === 401) {
        this.clear();
      }
      throw error;
    }
  }

  start(): () => void {
    this.consumers += 1;
    if (this.consumers === 1 && typeof BroadcastChannel !== "undefined") {
      this.channel = new BroadcastChannel("chess-auth-events");
      this.channel.onmessage = (event: MessageEvent<unknown>): void => {
        const data = event.data;
        if (typeof data !== "object" || data === null || !("type" in data) || data.type !== "changed") return;
        this.revision += 1;
        this.clear("loading");
        void this.restore();
      };
    }
    void this.restore();
    return () => {
      this.consumers -= 1;
      if (this.consumers === 0) {
        this.channel?.close();
        this.channel = null;
      }
    };
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

export const defaultSession = new AuthSession();
