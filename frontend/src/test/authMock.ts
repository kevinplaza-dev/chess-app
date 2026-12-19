import { vi } from "vitest";
import type { User } from "../types/api";

/**
 * Stand-in for ../auth/AuthProvider: `vi.mock("../auth/AuthProvider", () => import("./authMock"))`,
 * then set `auth.user` and the `session` mocks per test.
 */
export const auth = { user: null as User | null };
export const session = {
  authorized: vi.fn(), accessTokenNow: vi.fn(), deleteOnExit: vi.fn(), reloadUser: vi.fn(), logout: vi.fn(),
};
export const useAuth = () => ({ user: auth.user, status: auth.user ? "authenticated" : "anonymous", session });
