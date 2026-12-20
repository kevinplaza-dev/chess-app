import { lazy, Suspense, useLayoutEffect } from "react";
import { Link, Outlet, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { RegisterPage } from "./pages/RegisterPage";

// Home and the sign-in pages are the usual first visit and add almost nothing (Layout already needs
// AuthForm), so they stay in the entry chunk. Every other page loads its own chunk on first visit.
const BoardPage = lazy(() => import("./pages/BoardPage").then(m => ({ default: m.BoardPage })));
const GamePage = lazy(() => import("./pages/GamePage").then(m => ({ default: m.GamePage })));
const MatchmakingPage = lazy(() => import("./pages/MatchmakingPage").then(m => ({ default: m.MatchmakingPage })));
const HistoryPage = lazy(() => import("./pages/HistoryPage").then(m => ({ default: m.HistoryPage })));
const ImportPage = lazy(() => import("./pages/ImportPage").then(m => ({ default: m.ImportPage })));
const ReplayPage = lazy(() => import("./pages/ReplayPage").then(m => ({ default: m.ReplayPage })));
const WatchPage = lazy(() => import("./pages/WatchPage").then(m => ({ default: m.WatchPage })));
const AppearancePage = lazy(() => import("./pages/AppearancePage").then(m => ({ default: m.AppearancePage })));
const LeaderboardPage = lazy(() => import("./pages/LeaderboardPage").then(m => ({ default: m.LeaderboardPage })));
const ProfilePage = lazy(() => import("./pages/ProfilePage").then(m => ({ default: m.ProfilePage })));

/** Same look as the session check (DESIGN.md: status line and three static skeleton bars). */
function PageLoading() {
  return <section className="session-status page-width" aria-busy="true">
    <p role="status">Loading the page...</p>
    <div className="session-skeleton" aria-hidden="true"><span /><span /><span /></div>
  </section>;
}

/** Layout focuses the page heading on navigation; a page that was still loading then had none yet. */
function FocusHeading() {
  useLayoutEffect(() => { document.getElementById("main-content")?.querySelector<HTMLElement>("h1")?.focus(); }, []);
  return null;
}

// One boundary for every page: router navigations are transitions, so after the first page the current
// page stays on screen while the next one's chunk loads, instead of flashing the fallback.
const pages = <Suspense fallback={<PageLoading />}><Outlet /><FocusHeading /></Suspense>;

export function App() {
  return <Routes>
    <Route element={<Layout />}>
      <Route element={pages}>
        <Route index element={<HomePage />} />
        <Route path="login" element={<LoginPage />} />
        <Route path="register" element={<RegisterPage />} />
        <Route path="practice" element={<BoardPage />} />
        <Route path="play" element={<MatchmakingPage />} />
        <Route path="history" element={<HistoryPage />} />
        <Route path="history/import" element={<ImportPage />} />
        <Route path="history/:source/:id" element={<ReplayPage />} />
        <Route path="appearance" element={<AppearancePage />} />
        <Route path="games" element={<GamePage />} />
        <Route path="games/:id" element={<GamePage />} />
        <Route path="watch/:id" element={<WatchPage />} />
        <Route path="leaderboard" element={<LeaderboardPage />} />
        <Route path="players/:username" element={<ProfilePage />} />
        <Route path="*" element={<div className="not-found page-width">
          <h1 tabIndex={-1}>That page isn't on the board.</h1>
          <p>Check the address or head back to Chess Room.</p>
          <Link className="button-primary" to="/">Back to the room</Link>
        </div>} />
      </Route>
    </Route>
  </Routes>;
}
