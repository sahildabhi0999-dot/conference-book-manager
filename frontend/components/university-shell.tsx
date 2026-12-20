"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, apiRequest, MeResponse, revokeSession, UNIVERSITY_SESSION_KEY } from "../lib/admin-api";
import { canManageStaff, isUniversityRole, roleLabel } from "../lib/roles";
import { forgetUniversityConferences } from "../lib/use-university-conference";
import { UniversityIdentityProvider } from "../lib/university-identity";
import { Breadcrumbs } from "./breadcrumbs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Loading } from "@/components/ui/loading";
import { NavigationMenu, NavigationMenuItem, NavigationMenuLink, NavigationMenuList } from "@/components/ui/navigation-menu";
import { ChevronDownIcon, LogOutIcon, SettingsIcon } from "lucide-react";

const links = [
  {
    href: "/university",
    label: "Conferences",
    match: (path: string) => path === "/university" || path.startsWith("/university/conferences"),
  },
];
const staffLink = { href: "/university/staff", label: "Staff", match: (path: string) => path === "/university/staff" };

export default function UniversityShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isResearchPaperPreview = pathname.endsWith("/books/research-paper/preview");
  const [user, setUser] = useState<MeResponse | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  const expireSession = useCallback(() => {
    window.sessionStorage.removeItem(UNIVERSITY_SESSION_KEY);
    forgetUniversityConferences();
    setUser(null);
    router.replace("/university/login?reason=session");
  }, [router]);

  useEffect(() => {
    let active = true;
    const token = window.sessionStorage.getItem(UNIVERSITY_SESSION_KEY);
    if (!token) {
      router.replace("/university/login");
      return () => {
        active = false;
      };
    }

    const onExpired = () => expireSession();
    window.addEventListener("cbm:session-expired", onExpired);
    setReady(false);
    setError("");
    apiRequest<MeResponse>("/auth/me", {}, token)
      .then((identity) => {
        if (!active) return;
        if (
          identity.is_platform_admin ||
          !identity.university_id ||
          !isUniversityRole(identity.role)
        ) {
          window.sessionStorage.removeItem(UNIVERSITY_SESSION_KEY);
          router.replace("/university/login?reason=forbidden");
          return;
        }
        setUser(identity);
        setReady(true);
      })
      .catch((requestError: unknown) => {
        if (!active) return;
        if (requestError instanceof ApiError && requestError.status === 403) {
          window.sessionStorage.removeItem(UNIVERSITY_SESSION_KEY);
          router.replace("/university/login?reason=forbidden");
          return;
        }
        setError(
          requestError instanceof Error
            ? requestError.message
            : "University access could not be verified.",
        );
      });

    return () => {
      active = false;
      window.removeEventListener("cbm:session-expired", onExpired);
    };
  }, [attempt, expireSession, router]);

  async function signOut() {
    const token = window.sessionStorage.getItem(UNIVERSITY_SESSION_KEY);
    if (token) await revokeSession(token);
    window.sessionStorage.removeItem(UNIVERSITY_SESSION_KEY);
    forgetUniversityConferences();
    setUser(null);
    router.replace("/university/login");
  }

  if (!ready || !user) {
    return (
      <main className="center-state" aria-live="polite">
        <span className="eyebrow">ConferenceBookManager</span>
        {error ? (
          <>
            <p role="alert">{error}</p>
            <Button
              variant="outline"
              onClick={() => setAttempt((value) => value + 1)}
              type="button"
              className="button">
              Try again
            </Button>
          </>
        ) : (
          <Loading label="Verifying university access" />
        )}
      </main>
    );
  }

  const navLinks = canManageStaff(user.role) ? [...links, staffLink] : links;
  // Book pages carry their own trail in the book bar; other conference pages get a short breadcrumb.
  const showCrumbs = pathname.startsWith("/university/conferences/") && !/\/books\/[^/]+/.test(pathname);
  const organization = user.university_name || "Your organization";
  const initials = organization
    .split(/\s+/)
    .filter((word) => /^[A-Za-z]/.test(word))
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("");

  return (
    <div className={`uni-frame${isResearchPaperPreview ? " uni-frame-preview" : ""}`}>
      <a className="skip-link" href="#workspace-main">
        Skip to content
      </a>
      <header className="uni-topbar">
        <div className="uni-topbar-inner">
          <Link className="uni-brand" href="/university">
            <span aria-hidden="true" className="uni-brand-mark">
              <span />
              <span />
              <span />
            </span>
            <span className="uni-brand-name">ConferenceBookManager</span>
          </Link>
          <NavigationMenu aria-label="University workspace" className="uni-nav" viewport={false}>
            <NavigationMenuList className="gap-1">
              {navLinks.map((link) => (
                <NavigationMenuItem key={link.href}>
                  <NavigationMenuLink asChild active={link.match(pathname)}>
                    <Link aria-current={link.match(pathname) ? "page" : undefined} className="uni-nav-link" href={link.href}>
                      {link.label}
                    </Link>
                  </NavigationMenuLink>
                </NavigationMenuItem>
              ))}
            </NavigationMenuList>
          </NavigationMenu>
          <div className="uni-account">
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  className="uni-profile-trigger inline-flex h-auto min-h-11 items-center gap-1.5 bg-transparent py-1 pr-2.5 pl-1 text-white hover:bg-white/12 hover:text-white data-[state=open]:bg-white/12"
                  type="button"
                  variant="ghost">
                  <span aria-hidden="true" className="uni-org-badge">
                    {initials || "U"}
                  </span>
                  <ChevronDownIcon aria-hidden="true" className="uni-profile-chevron" />
                  {/* Named by hidden text, not aria-label, so the visible initials never contradict the name. */}
                  <span className="sr-only">Profile and settings for {user.email}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="uni-profile-menu w-[min(300px,calc(100vw-24px))] rounded-2xl p-2" sideOffset={10}>
                <DropdownMenuLabel className="uni-profile-card grid grid-cols-[36px_minmax(0,1fr)] items-center gap-x-3 gap-y-2.5 px-2 pt-2 pb-3 font-normal">
                  <span aria-hidden="true" className="uni-org-badge">
                    {initials || "U"}
                  </span>
                  <span className="uni-profile-text">
                    <strong>{organization}</strong>
                    <small>{user.email}</small>
                    {user.organization_code && <small>Code {user.organization_code}</small>}
                  </span>
                  <Badge className="university-role-badge">{roleLabel(user.role)}</Badge>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild className="uni-profile-item cursor-pointer gap-2.5 rounded-xl px-2.5 py-2.5 text-[14px] font-semibold text-peacock no-underline [&_svg]:text-peacock">
                  <Link href="/university/settings">
                    <SettingsIcon aria-hidden="true" />
                    Settings
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="uni-profile-item cursor-pointer gap-2.5 rounded-xl px-2.5 py-2.5 text-[14px] font-semibold text-peacock [&_svg]:text-peacock" onSelect={() => void signOut()}>
                  <LogOutIcon aria-hidden="true" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>
      {user.role === "viewer" && (
        <div className="university-readonly-banner" role="status">
          Viewer access: you can view conference books and download PDFs, but owners and editors make changes.
        </div>
      )}
      <main className="university-page-content uni-main" id="workspace-main">
        {showCrumbs && (
          <div className="uni-crumbs">
            <Breadcrumbs />
          </div>
        )}
        <UniversityIdentityProvider user={user}>{children}</UniversityIdentityProvider>
      </main>
    </div>
  );
}
