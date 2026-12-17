import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { GamePage } from "../pages/GamePage";
import { HistoryPage } from "../pages/HistoryPage";
import { ImportPage } from "../pages/ImportPage";
import { ReplayPage } from "../pages/ReplayPage";
import { WatchPage } from "../pages/WatchPage";

const { session, auth } = vi.hoisted(() => ({
  session: { authorized: vi.fn(), accessTokenNow: vi.fn(), restore: vi.fn() },
  auth: { status: "error" as "error" | "loading" },
}));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    user: null, status: auth.status, session,
    error: auth.status === "error" ? "Could not reach the server." : null,
  }),
}));
beforeEach(() => { auth.status = "error"; });

const gameId = "33333333-3333-4333-8333-333333333333";
const paths = [
  "/games", `/games/${gameId}`, "/history", "/history/import",
  `/history/online/${gameId}`, `/watch/${gameId}#k=watch-key`,
];

function page(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/games" element={<GamePage />} />
    <Route path="/games/:id" element={<GamePage />} />
    <Route path="/history" element={<HistoryPage />} />
    <Route path="/history/import" element={<ImportPage />} />
    <Route path="/history/:source/:id" element={<ReplayPage />} />
    <Route path="/watch/:id" element={<WatchPage />} />
    <Route path="/login" element={<h1>Sign in page</h1>} />
  </Routes></MemoryRouter>);
}

it.each(paths)("%s offers a retry instead of a sign-in link when the session restore fails", async path => {
  page(path);
  expect(screen.getByRole("heading", { name: "We couldn't check your session." })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Could not reach the server.");
  expect(screen.queryByRole("link", { name: /sign in/i })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Sign in page" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(session.restore).toHaveBeenCalledOnce();
  expect(session.authorized).not.toHaveBeenCalled();
  expect(session.accessTokenNow).not.toHaveBeenCalled();
});

it.each(paths)("%s shows the shared session check while restoring", path => {
  auth.status = "loading";
  page(path);
  expect(screen.getByRole("status")).toHaveTextContent("Checking your session...");
});
