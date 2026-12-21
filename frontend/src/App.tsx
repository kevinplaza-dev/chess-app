import { ArrowClockwise } from "@phosphor-icons/react";
import { lazy, Suspense, useLayoutEffect } from "react";
import { Link, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { Layout } from "./components/Layout";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { RegisterPage } from "./pages/RegisterPage";

/**
 * A page chunk that cannot load (offline, or removed by a redeploy) would otherwise blank the whole app.
 * Same look as the session error in SessionStatus; React.lazy keeps the failure, so trying again reloads.
 */
function PageFailed() {
  return <section className="session-status page-width">
    <h1 tabIndex={-1}>This page didn't load</h1>
    <p>Check your connection, then try again.</p>
    <button type="button" className="button-primary" onClick={() => location.reload()}>
      Try again<ArrowClockwise size={18} aria-hidden="true" />
    </button>
  </section>;
}
const failed = () => ({ default: PageFailed });

// Home and the sign-in pages are the usual first visit and add almost nothing (Layout already needs
// AuthForm), so they stay in the entry chunk. Every other page has its own chunk, fetched on first visit or by
// prefetchPages once the first load is done.
const pageModules = {
  BoardPage: () => import("./pages/BoardPage"),
  GamePage: () => import("./pages/GamePage"),
  MatchmakingPage: () => import("./pages/MatchmakingPage"),
  HistoryPage: () => import("./pages/HistoryPage"),
  ImportPage: () => import("./pages/ImportPage"),
  ReplayPage: () => import("./pages/ReplayPage"),
  WatchPage: () => import("./pages/WatchPage"),
  AppearancePage: () => import("./pages/AppearancePage"),
  LeaderboardPage: () => import("./pages/LeaderboardPage"),
  ProfilePage: () => import("./pages/ProfilePage"),
};
const BoardPage = lazy(() => pageModules.BoardPage().then(m => ({ default: m.BoardPage }), failed));
const GamePage = lazy(() => pageModules.GamePage().then(m => ({ default: m.GamePage }), failed));
const MatchmakingPage = lazy(() => pageModules.MatchmakingPage().then(m => ({ default: m.MatchmakingPage }), failed));
const HistoryPage = lazy(() => pageModules.HistoryPage().then(m => ({ default: m.HistoryPage }), failed));
const ImportPage = lazy(() => pageModules.ImportPage().then(m => ({ default: m.ImportPage }), failed));
const ReplayPage = lazy(() => pageModules.ReplayPage().then(m => ({ default: m.ReplayPage }), failed));
const WatchPage = lazy(() => pageModules.WatchPage().then(m => ({ default: m.WatchPage }), failed));
const AppearancePage = lazy(() => pageModules.AppearancePage().then(m => ({ default: m.AppearancePage }), failed));
const LeaderboardPage = lazy(() => pageModules.LeaderboardPage().then(m => ({ default: m.LeaderboardPage }), failed));
const ProfilePage = lazy(() => pageModules.ProfilePage().then(m => ({ default: m.ProfilePage }), failed));

/** Fetches every lazy page; main.tsx runs it while the browser is idle after the first load. */
export const prefetchPages = () => Promise.allSettled(Object.values(pageModules).map(load => load()));

/** Same look as the session check (DESIGN.md: status line and three static skeleton bars). */
function PageLoading() {
  return <section className="session-status page-width" aria-busy="true">
    <p role="status">Loading…</p>
    <div className="session-skeleton" aria-hidden="true"><span /><span /><span /></div>
  </section>;
}

function NotFound() {
  const { pathname } = useLocation();
  return <div className="not-found page-width">
    <h1 tabIndex={-1}>Page not found</h1>
    <p>Nothing is at <code>{pathname}</code>. Check the address for a typo.</p>
    <div className="hero-actions">
      <Link className="button-primary" to="/">Go to the home page</Link>
    </div>
    <p className="not-found-more">Or open the <Link className="text-link" to="/practice">practice board</Link> or
      the <Link className="text-link" to="/leaderboard">leaderboard</Link>.</p>
  </div>;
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
        <Route path="*" element={<NotFound />} />
      </Route>
    </Route>
  </Routes>;
}
