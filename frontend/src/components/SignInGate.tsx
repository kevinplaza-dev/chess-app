import { Link } from "react-router-dom";
import { isReturnPath } from "./AuthForm";

/** What a signed-out visitor sees on a page that needs an account; signing in or registering comes back to `from`. */
export function SignInGate({ title, lead, from }: { title: string; lead: string; from: string }) {
  const state = isReturnPath(from) ? { from } : undefined;
  return <section className="sign-in-gate page-width">
    <h1 tabIndex={-1}>{title}</h1>
    <p>{lead}</p>
    <div className="hero-actions">
      <Link className="button-primary" to="/login" state={state}>Sign in</Link>
      <Link className="text-link" to="/register" state={state}>Create account</Link>
    </div>
  </section>;
}
