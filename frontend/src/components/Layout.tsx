import { Palette } from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { isReturnPath } from "./AuthForm";
import { Avatar } from "./Avatar";
import { piecePaths } from "./Piece";

export function Layout() {
  const { user, status, session } = useAuth();
  const { pathname, search, state } = useLocation();
  const main = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    const page = pathname === "/login" ? "Sign in" : pathname === "/register" ? "Create account"
      : pathname.startsWith("/history") ? "Game history" : pathname === "/practice" ? "Practice board" : pathname === "/play" ? "Rated play" : pathname.startsWith("/games") ? "New game" : pathname === "/appearance" ? "Appearance" : pathname.startsWith("/watch") ? "Watching a game" : pathname === "/leaderboard" ? "Leaderboard" : pathname.startsWith("/players/") ? "Player profile" : pathname === "/" ? user ? "Home" : null : "Page not found";
    document.title = page ? `${page} | Chess Room` : "Chess Room";
    main.current?.querySelector<HTMLElement>("h1")?.focus();
  }, [pathname, status]);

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
            <svg viewBox="11 3 26 39" width="18" height="27" aria-hidden="true" fill="currentColor">
              <path d={piecePaths.n} /><path d="M16 35h16l3 6H13z" />
            </svg>
          </span>
          <span>Chess Room</span>
        </Link>
        <nav aria-label="Main navigation" className="main-nav">
          <NavLink className="nav-link" to="/practice" end>Practice</NavLink>
          <NavLink className="nav-link" to="/play" end>Play</NavLink>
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
