"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { ChevronDownIcon, LogOutIcon, SettingsIcon } from "lucide-react";
import {
  apiRequest,
  MeResponse,
  ADMIN_SESSION_KEY,
  revokeSession,
} from "../lib/admin-api";
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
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

const links = [
  { href: "/admin", label: "Overview", icon: "◈" },
  { href: "/admin/universities", label: "Universities", icon: "⌂" },
  { href: "/admin/registrations", label: "Registrations", icon: "✉" },
  { href: "/admin/conferences", label: "Conferences", icon: "❖" },
];

const AdminUserContext = createContext<MeResponse | null>(null);

/** The signed-in platform admin, for pages inside AdminShell. */
export function useAdminUser(): MeResponse {
  const user = useContext(AdminUserContext);
  if (!user) throw new Error("useAdminUser must be used inside AdminShell.");
  return user;
}

export default function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<MeResponse | null>(null);
  const [ready, setReady] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const expireSession = useCallback(() => {
    setUser(null);
    router.replace("/admin/login?reason=session");
  }, [router]);

  useEffect(() => {
    let active = true;
    const token = window.sessionStorage.getItem(ADMIN_SESSION_KEY);
    if (!token) {
      router.replace("/admin/login");
      return () => {
        active = false;
      };
    }

    const onExpired = () => expireSession();
    window.addEventListener("cbm:session-expired", onExpired);
    apiRequest<MeResponse>("/auth/me", {}, token)
      .then((identity) => {
        if (!active) return;
        if (!identity.is_platform_admin) {
          window.sessionStorage.removeItem(ADMIN_SESSION_KEY);
          router.replace("/admin/login?reason=forbidden");
          return;
        }
        setUser(identity);
        setReady(true);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (!(error instanceof Error) || !("status" in error && error.status === 401)) {
          router.replace("/admin/login?reason=unavailable");
        }
      });

    return () => {
      active = false;
      window.removeEventListener("cbm:session-expired", onExpired);
    };
  }, [expireSession, router]);

  async function signOut() {
    const token = window.sessionStorage.getItem(ADMIN_SESSION_KEY);
    if (token) await revokeSession(token);
    window.sessionStorage.removeItem(ADMIN_SESSION_KEY);
    setUser(null);
    router.replace("/admin/login");
  }

  if (!ready || !user) {
    return (
      <main className="center-state admin-theme" aria-live="polite">
        <span className="eyebrow">ConferenceBookManager</span>
        <Loading label="Verifying administrator access" />
      </main>
    );
  }

  const currentLabel =
    links.find((link) => link.href === pathname)?.label ?? (pathname === "/admin/settings" ? "Settings" : "Administration");
  const initial = (user.email.match(/[a-z0-9]/i)?.[0] ?? "A").toUpperCase();

  return (
    <div className="admin-frame app-frame admin-theme">
      <aside className={`sidebar app-sidebar${menuOpen ? " sidebar-open" : ""}`}>
        <Link className="brand app-brand" href="/admin" onClick={() => setMenuOpen(false)}>
          <span aria-hidden="true" className="app-brand-mark">
            CB
          </span>
          <span>
            Conference<span className="app-brand-light">Book</span>Manager
          </span>
        </Link>
        <p className="admin-console-tag">Platform console</p>
        <NavigationMenu aria-label="Platform administration" className="admin-nav" orientation="vertical" viewport={false}>
          <NavigationMenuList className="flex-col items-stretch gap-1">
            {links.map((link) => (
              <NavigationMenuItem key={link.href}>
                <NavigationMenuLink asChild active={pathname === link.href}>
                  <Link
                    aria-current={pathname === link.href ? "page" : undefined}
                    className={`nav-link${pathname === link.href ? " nav-link-active" : ""}`}
                    href={link.href}
                    onClick={() => setMenuOpen(false)}
                  >
                    <span aria-hidden="true" className="app-nav-icon">
                      {link.icon}
                    </span>
                    {link.label}
                  </Link>
                </NavigationMenuLink>
              </NavigationMenuItem>
            ))}
          </NavigationMenuList>
        </NavigationMenu>
        <div className="sidebar-foot app-account">
          <span className="eyebrow">Access level</span>
          <strong>Platform Admin</strong>
        </div>
      </aside>

      <div className="main-column app-main">
        <header className="topbar app-topbar">
          <Button aria-expanded={menuOpen} className="menu-toggle" onClick={() => setMenuOpen((open) => !open)} size="sm" type="button" variant="outline">
            {menuOpen ? "Close" : "Menu"}
          </Button>
          <Breadcrumb aria-label="Breadcrumb" className="breadcrumbs">
            <BreadcrumbList className="gap-[11px]">
              <BreadcrumbItem>Platform</BreadcrumbItem>
              <BreadcrumbSeparator>/</BreadcrumbSeparator>
              <BreadcrumbItem>
                <BreadcrumbPage>
                  <strong>{currentLabel}</strong>
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          <div className="topbar-user">
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  className="admin-profile-trigger inline-flex h-auto min-h-10 items-center gap-1.5 rounded-full bg-transparent py-1 pr-2 pl-1 text-[#13202c] hover:bg-[#13202c]/8 hover:text-[#13202c] data-[state=open]:bg-[#13202c]/8"
                  type="button"
                  variant="ghost">
                  <span aria-hidden="true" className="admin-profile-avatar" style={{ color: "#fff" }}>
                    {initial}
                  </span>
                  <ChevronDownIcon aria-hidden="true" className="size-4 opacity-70" />
                  <span className="sr-only">Profile and settings for {user.email}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-[min(290px,calc(100vw-24px))] rounded-xl p-2" sideOffset={8}>
                <DropdownMenuLabel className="grid grid-cols-[34px_minmax(0,1fr)] items-center gap-x-3 px-2 pt-2 pb-3 font-normal">
                  <span aria-hidden="true" className="admin-profile-avatar" style={{ color: "#fff" }}>
                    {initial}
                  </span>
                  <span className="admin-profile-text">
                    <strong>{user.email}</strong>
                    <small>Platform Admin</small>
                  </span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild className="cursor-pointer gap-2.5 rounded-lg px-2.5 py-2.5 text-[14px] font-semibold text-[#13202c] no-underline [&_svg]:text-[#13202c]">
                  <Link href="/admin/settings" onClick={() => setMenuOpen(false)}>
                    <SettingsIcon aria-hidden="true" />
                    Settings
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="cursor-pointer gap-2.5 rounded-lg px-2.5 py-2.5 text-[14px] font-semibold text-[#13202c] [&_svg]:text-[#13202c]" onSelect={() => void signOut()}>
                  <LogOutIcon aria-hidden="true" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <main className="page-content">
          <AdminUserContext.Provider value={user}>{children}</AdminUserContext.Provider>
        </main>
      </div>
    </div>
  );
}
