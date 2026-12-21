import type { z } from "zod";

export type AuthField = "username" | "email" | "password";
export type FieldErrors = Partial<Record<AuthField, string>>;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly fields: FieldErrors = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The API answered, but not in a shape this version understands: asking again gives the same answer. */
export class InvalidResponseError extends ApiError {}

function waitText(seconds: number): string {
  const [amount, unit] = seconds < 60 ? [seconds, "second"]
    : seconds < 3600 ? [Math.ceil(seconds / 60), "minute"] : [Math.ceil(seconds / 3600), "hour"];
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
}

export async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");
  // FormData (avatar uploads) needs the browser's own multipart boundary header, so leave it unset.
  if (options.body !== undefined && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      ...options,
      headers,
      credentials: "same-origin",
      // Callers may pass their own signal (e.g. a longer timeout for uploads).
      signal: options.signal ?? AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ApiError(0, "Could not reach the server. Check your connection and try again.");
  }
  let body: unknown;
  try {
    // 204 No Content has no body; callers pass z.undefined() for it.
    body = response.status === 204 ? undefined : await response.json();
  } catch {
    throw new ApiError(response.status, "The server returned an unexpected response.");
  }
  if (!response.ok) {
    const detail = typeof body === "object" && body !== null && "detail" in body
      ? body.detail : undefined;
    const fields: FieldErrors = {};
    if (response.status === 422 && Array.isArray(detail)) {
      for (const entry of detail as unknown[]) {
        if (typeof entry !== "object" || entry === null || !("loc" in entry)) continue;
        const location: unknown = entry.loc;
        if (!Array.isArray(location) || location[0] !== "body") continue;
        const field: unknown = location[1];
        if (field === "email") fields.email = "Enter a valid email address.";
        if (field === "username") {
          fields.username = "type" in entry && entry.type === "username_not_allowed"
            ? "That username isn't allowed. Choose a different one."
            : "Use 3–24 letters, numbers or underscores.";
        }
        if (field === "password") fields.password = "Check your password's length. Long passwords with symbols may need shortening.";
      }
    }
    const delay = Number(response.headers.get("Retry-After"));
    let message = typeof detail === "string" ? detail : "Check the highlighted fields and try again.";
    if (response.status === 429 && Number.isInteger(delay) && delay > 0 && delay <= 86_400) {
      message = `${message.replace(/ Please try again later\.$/, "")} Try again in ${waitText(delay)}.`;
    }
    throw new ApiError(response.status, message, fields);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new InvalidResponseError(502, "The server returned an invalid response.");
  return parsed.data;
}
