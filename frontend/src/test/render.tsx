import { render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { App } from "../App";
import { AuthProvider } from "../auth/AuthProvider";
import { AuthSession } from "../auth/session";
import { GamePage } from "../pages/GamePage";
import { FakeSocket, gameId, liveGame } from "./fixtures";

/** The whole app with a real AuthSession over the stubbed fetch. */
export function renderApp(path: string) {
  return render(<MemoryRouter initialEntries={[path]}>
    <AuthProvider session={new AuthSession()}><App /></AuthProvider>
  </MemoryRouter>);
}

export function renderGamePage(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/games" element={<GamePage />} />
    <Route path="/games/:id" element={<GamePage />} />
    <Route path="/login" element={<h1>Sign in page</h1>} />
  </Routes></MemoryRouter>);
}

/** Opens the game room, connects its socket and delivers `state`. Stub WebSocket with FakeSocket first. */
export async function renderGame(state: unknown = liveGame): Promise<FakeSocket> {
  renderGamePage(`/games/${gameId}`);
  const ws = await FakeSocket.opened();
  ws.receive(state);
  return ws;
}
