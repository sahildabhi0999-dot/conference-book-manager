"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useUniversityConference } from "../lib/use-university-conference";
import { activePage, BOOKS, bookPath, conferencePath, parseUniversityPath } from "../lib/site-nav";
import type { BookKey } from "../lib/site-nav";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { NavigationMenu, NavigationMenuItem, NavigationMenuLink, NavigationMenuList } from "@/components/ui/navigation-menu";

const BOOK_KEYS: BookKey[] = ["research-paper", "poster"];

/** The bar on every page of a book: which conference, which book, and every page of that book one click away. */
export function BookNav({ conferenceId, book }: { conferenceId: string; book: BookKey }) {
  const pathname = usePathname();
  const { rest } = parseUniversityPath(pathname);
  const { conference } = useUniversityConference(conferenceId);
  const current = activePage(book, rest);
  const base = bookPath(conferenceId, book);
  const pages = BOOKS[book].pages;
  const generate = pages[pages.length - 1];
  return (
    <div className={`cbm-booknav cbm-booknav-${book}`}>
      <div className="cbm-booknav-inner">
        <div className="cbm-booknav-head">
          <Breadcrumb aria-label="Conference" className="cbm-booknav-trail">
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink asChild>
                  <Link href="/university">Conferences</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator>/</BreadcrumbSeparator>
              <BreadcrumbItem>
                <BreadcrumbLink asChild>
                  <Link href={conferencePath(conferenceId)}>{conference?.title ?? "Conference"}</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          <NavigationMenu aria-label="Books of this conference" className="cbm-booknav-switch" viewport={false}>
            <NavigationMenuList>
              {BOOK_KEYS.map((key) => (
                <NavigationMenuItem key={key}>
                  <NavigationMenuLink asChild active={key === book}>
                    <Link aria-current={key === book ? "true" : undefined} className={`cbm-booknav-book cbm-booknav-book-${key}`} href={bookPath(conferenceId, key)}>
                      <span aria-hidden="true" className="cbm-booknav-book-icon" />
                      {BOOKS[key].title}
                    </Link>
                  </NavigationMenuLink>
                </NavigationMenuItem>
              ))}
            </NavigationMenuList>
          </NavigationMenu>
        </div>
        <NavigationMenu aria-label={`${BOOKS[book].title} pages`} className="cbm-booknav-tabs" viewport={false}>
          {/* One row that scrolls sideways on small screens, as before. */}
          <NavigationMenuList className="flex-nowrap">
            {pages.map((page) => (
              <NavigationMenuItem className={page === generate ? "cbm-booknav-tab-generate-item" : undefined} key={page.label}>
                <NavigationMenuLink asChild active={page === current}>
                  <Link
                    aria-current={page === current ? "page" : undefined}
                    className={`cbm-booknav-tab${page === generate ? " cbm-booknav-tab-generate" : ""}`}
                    href={`${base}${page.path}`}
                    title={page.hint}
                  >
                    {page.label}
                  </Link>
                </NavigationMenuLink>
              </NavigationMenuItem>
            ))}
          </NavigationMenuList>
        </NavigationMenu>
      </div>
    </div>
  );
}
