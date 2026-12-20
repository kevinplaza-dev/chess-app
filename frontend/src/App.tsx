import { lazy, Suspense, useLayoutEffect } from "react";
import { Link, Outlet, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { RegisterPage } from "./pages/RegisterPage";

/** A page chunk that cannot load (offline, or removed by a redeploy) would otherwise blank the whole app. */
function PageFailed() {
  return <div className="not-found page-width">
    <h1 tabIndex={-1}>This page didn't load.</h1>
    <p>Check your connection, then try again.</p>
    <button type="button" className="button-primary" onClick={() => location.reload()}>Try again</button>
  </div>;
}
const failed = () => ({ default: PageFailed });

// Home and the sign-in pages are the usual first visit and add almost nothing (Layout already needs
// AuthForm), so they stay in the entry chunk. Every other page loads its own chunk on first visit.
const BoardPage = lazy(() => import("./pages/BoardPage").then(m => ({ default: m.BoardPage }), failed));
const GamePage = lazy(() => import("./pages/GamePage").then(m => ({ default: m.GamePage }), failed));
const MatchmakingPage = lazy(() => import("./pages/MatchmakingPage").then(m => ({ default: m.MatchmakingPage }), failed));
const HistoryPage = lazy(() => import("./pages/HistoryPage").then(m => ({ default: m.HistoryPage }), failed));
const ImportPage = lazy(() => import("./pages/ImportPage").then(m => ({ default: m.ImportPage }), failed));
const ReplayPage = lazy(() => import("./pages/ReplayPage").then(m => ({ default: m.ReplayPage }), failed));
const WatchPage = lazy(() => import("./pages/WatchPage").then(m => ({ default: m.WatchPage }), failed));
const AppearancePage = lazy(() => import("./pages/AppearancePage").then(m => ({ default: m.AppearancePage }), failed));
const LeaderboardPage = lazy(() => import("./pages/LeaderboardPage").then(m => ({ default: m.LeaderboardPage }), failed));
const ProfilePage = lazy(() => import("./pages/ProfilePage").then(m => ({ default: m.ProfilePage }), failed));

/** Same look as the session check (DESIGN.md: status line and three static skeleton bars). */
function PageLoading() {
  return <section className="session-status page-width" aria-busy="true">
    <p role="status">Loading the page...</p>
    <div className="session-skeleton" aria-hidden="true"><span /><span /><span /></div>
  </section>;
}

/** Layout focuses the page heading on navigation; a page that was still loading then had none yet. */
function FocusHeading() {
  useLayoutEffect(() => {
    const main = document.getElementById("main-content");
    // Only if the user has not moved focus while the page loaded.
    if (document.activeElement !== document.body && document.activeElement !== main) return;
    main?.querySelector<HTMLElement>("h1")?.focus();
  }, []);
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
