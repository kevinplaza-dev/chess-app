import { Palette } from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { isReturnPath } from "./AuthForm";
import { Avatar } from "./Avatar";

/** The brand knight, drawn for a 24px grid so it stays crisp at tile size (the board pieces are drawn to be stroked). */
const BRAND_KNIGHT = "M7.2 17.8C7.2 15.4 8.4 13.7 10.5 12.5L6.4 14C5.3 14.4 4.2 13.7 4.1 12.6C4 11.8 4.3 11 4.9 10.4L9.4 5.2L10.2 2.6C10.4 2 11.2 1.9 11.6 2.4L12.8 3.9C16.6 4.7 19 8.4 18.7 12.8L18.4 17.8Z"
  + "M8.9 8.1a.95 .95 0 1 0 1.9 0a.95 .95 0 1 0-1.9 0Z"
  + "M6.2 18.9h12a1 1 0 0 1 1 .8l.3 1.4a.8 .8 0 0 1-.8 1H5.7a.8 .8 0 0 1-.8-1l.3-1.4a1 1 0 0 1 1-.8Z";

const focusHeading = (main: HTMLElement | null) => main?.querySelector<HTMLElement>("h1")?.focus();

export function Layout() {
  const { user, status, session } = useAuth();
  const { pathname, search, state } = useLocation();
  const main = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    const page = pathname === "/login" ? "Sign in" : pathname === "/register" ? "Create account"
      : /^\/history\/(online|import)\//.test(pathname) ? "Game replay" : pathname.startsWith("/history") ? "Game history" : pathname === "/practice" ? "Practice board" : pathname === "/play" ? "Rated play" : pathname === "/games" ? "New game" : pathname.startsWith("/games/") ? "Game" : pathname === "/appearance" ? "Appearance" : pathname.startsWith("/watch") ? "Watching a game" : pathname === "/leaderboard" ? "Leaderboard" : pathname.startsWith("/players/") ? "Player profile" : pathname === "/" ? user ? "Home" : null : "Page not found";
    document.title = page ? `${page} | Chess Room` : "Chess Room";
  }, [pathname, status]);
  useLayoutEffect(() => { focusHeading(main.current); }, [pathname]);
  // The session check can finish while someone is typing on a page that works signed out: leave their focus alone.
  useLayoutEffect(() => {
    if (document.activeElement === document.body || document.activeElement === main.current) focusHeading(main.current);
  }, [status]);

  // Signing in from a room invite (or another allowed page) comes back to it; switching between
  // sign-in and registration keeps the return path the auth page was handed.
  const here = `${pathname}${search}`;
  const handed: unknown = typeof state === "object" && state !== null && "from" in state ? state.from : null;
  const from = isReturnPath(here) ? here : isReturnPath(handed) ? handed : null;
  const authState = from ? { from } : undefined;

  async function logout(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await session.logout(); }
    catch (failure: unknown) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }

  return <div className={`app-shell${pathname === "/practice" || pathname === "/play" || pathname.startsWith("/games") || pathname.startsWith("/watch") || pathname.startsWith("/history") ? " board-shell" : ""}`}>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <header className="site-header">
      <div className="page-width header-inner">
        <Link to="/" className="brand" aria-label="Chess Room home">
          <span className="brand-mark">
            <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="currentColor" fillRule="evenodd">
              <path d={BRAND_KNIGHT} />
            </svg>
          </span>
          <span>Chess Room</span>
        </Link>
        <nav aria-label="Main navigation" className="main-nav">
          <NavLink className="nav-link" to="/practice" end>Practice</NavLink>
          {/* Computer and private games (/games, unrated) belong under Play too, so Play stays current there:
              "true" (current section), not "page", since the link itself goes to /play. */}
          {pathname.startsWith("/games")
            ? <Link className="nav-link" to="/play" aria-current="true">Play</Link>
            : <NavLink className="nav-link" to="/play" end>Play</NavLink>}
          <NavLink className="nav-link" to="/leaderboard" end>Leaderboard</NavLink>
          {status === "authenticated" && user && <NavLink className="nav-link" to="/history">History</NavLink>}
        </nav>
        {/* After the main links in DOM and tab order; on narrow screens it sits on the brand's row (styles.css). */}
        <nav aria-label="Account" className="nav-account">
          <NavLink className="nav-icon" to="/appearance" end aria-label="Appearance" title="Appearance">
            <Palette size={20} weight="bold" aria-hidden="true" />
          </NavLink>
          {status === "authenticated" && user ? <>
            <NavLink className="nav-link nav-profile" to={`/players/${user.username}`} end>
              <Avatar username={user.username} avatarKey={user.avatar_key} size="sm" decorative />
              <span className="nav-username">@{user.username}</span>
            </NavLink>
            <button type="button" className="nav-link nav-signout" onClick={() => { void logout(); }} disabled={busy}>
              {busy ? "Signing out…" : "Sign out"}
            </button>
          </> : status === "anonymous" ? <>
            {pathname !== "/login" && <NavLink className="nav-link" to="/login" state={authState}>Sign in</NavLink>}
            {pathname !== "/register" && <Link className="button-quiet nav-register" to="/register" state={authState}>Create account</Link>}
          </> : null}
        </nav>
      </div>
    </header>
    {error && <p className="error-banner page-width logout-error" role="alert">{error}</p>}
    <main ref={main} id="main-content" tabIndex={-1}><Outlet /></main>
    <footer className="site-footer page-width"><span>© {new Date().getFullYear()} Chess Room</span></footer>
  </div>;
}
