import { Horse, Palette, Trophy } from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { isReturnPath } from "./AuthForm";
import { Avatar } from "./Avatar";

export function Layout() {
  const { user, status, session } = useAuth();
  const { pathname, search, state } = useLocation();
  const main = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    const page = pathname === "/login" ? "Sign in" : pathname === "/register" ? "Create account"
      : pathname.startsWith("/history") ? "Game history" : pathname === "/practice" ? "Practice board" : pathname === "/play" ? "Rated play" : pathname.startsWith("/games") ? "Online rooms" : pathname === "/appearance" ? "Appearance" : pathname.startsWith("/watch") ? "Watching a game" : pathname === "/leaderboard" ? "Leaderboard" : pathname.startsWith("/players/") ? "Player profile" : pathname === "/" ? user ? "Your account" : "Welcome" : "Page not found";
    document.title = `${page} | Chess Room`;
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
          <span className="brand-mark"><Horse size={27} weight="fill" aria-hidden="true" /></span>
          <span>Chess Room<span className="brand-period">.</span></span>
        </Link>
        <nav aria-label="Main navigation" className="main-nav">
          <Link className="nav-link" to="/practice">Practice</Link>
          <Link className="nav-link" to="/play">Play</Link>
          <Link className="nav-link nav-leaderboard" to="/leaderboard" aria-current={pathname === "/leaderboard" ? "page" : undefined}>
            <Trophy size={20} weight="bold" aria-hidden="true" /><span className="nav-leaderboard-label">Leaderboard</span>
          </Link>
          <Link className="nav-link nav-appearance" to="/appearance" aria-current={pathname === "/appearance" ? "page" : undefined}>
            <Palette size={20} weight="bold" aria-hidden="true" /><span className="nav-appearance-label">Appearance</span>
          </Link>
          {status === "authenticated" && user && <Link className="nav-link" to="/history">History</Link>}
        </nav>
        {/* After the main links in DOM and tab order; on narrow screens it sits on the brand's row (styles.css). */}
        {status === "authenticated" && user ? <nav aria-label="Account" className="nav-account">
          <Link className="nav-link nav-profile" to={`/players/${user.username}`}
            aria-current={pathname === `/players/${user.username}` ? "page" : undefined}>
            <Avatar username={user.username} avatarKey={user.avatar_key} size="sm" decorative />
            <span className="nav-username">@{user.username}</span>
          </Link>
          <button className="button-quiet" onClick={() => { void logout(); }} disabled={busy}>
            {busy ? "Signing out..." : "Sign out"}
          </button>
        </nav> : status === "anonymous" ? <nav aria-label="Account" className="nav-account">
          {pathname !== "/login" && <Link className="nav-link" to="/login" state={authState}>Sign in</Link>}
          {pathname !== "/register" && <Link className="button-quiet nav-register" to="/register" state={authState}>Create account</Link>}
        </nav> : null}
      </div>
    </header>
    {error && <p className="error-banner page-width logout-error" role="alert">{error}</p>}
    <main ref={main} id="main-content" tabIndex={-1}><Outlet /></main>
    <footer className="site-footer page-width"><span>Chess Room</span><span>A place to think and play.</span></footer>
  </div>;
}
