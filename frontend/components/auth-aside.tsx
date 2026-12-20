import Link from "next/link";
import { PosterWall } from "./site/poster-wall";

/** The left panel shared by the account pages (matches the sign-in page). */
export function AuthAside({
  label,
  foot = ["Account recovery", "Links expire after 30 minutes"],
}: {
  label: string;
  foot?: [string, string];
}) {
  return (
    <section className="lg-art login-aside" aria-label="ConferenceBookManager introduction">
      <Link className="auth-brand" href="/">
        ConferenceBookManager
      </Link>
      <div className="auth-copy">
        <p className="auth-kicker">{label}</p>
        <p className="auth-title">The whole conference, bound in two books.</p>
      </div>
      <PosterWall count={6} className="auth-wall" />
      <div className="lg-foot login-aside-footer">
        <span>{foot[0]}</span>
        <span>{foot[1]}</span>
      </div>
    </section>
  );
}
