import Link from "next/link";
import { PosterWall } from "../components/site/poster-wall";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Page not found: ConferenceBookManager" };

/** Shown for any address that does not exist. */
export default function NotFound() {
  return (
    <main className="nf">
      <div className="nf-inner">
        <div className="nf-copy">
          <Link className="auth-brand" href="/">
            ConferenceBookManager
          </Link>
          <p className="nf-code">Page not found</p>
          <h1>This page is not in the book.</h1>
          <p>The address may be mistyped, or the page has moved. These will get you back on track:</p>
          <div className="nf-actions">
            <Button asChild size="lg">
              <Link className="nf-primary" href="/">
                Go to the home page
              </Link>
            </Button>
            <Button asChild className="border-2 border-white/80 bg-transparent text-white hover:bg-white hover:text-peacock" size="lg" variant="outline">
              <Link className="nf-secondary" href="/university/login">
                Sign in to your workspace
              </Link>
            </Button>
          </div>
        </div>
        <PosterWall count={6} className="nf-wall" />
      </div>
    </main>
  );
}
