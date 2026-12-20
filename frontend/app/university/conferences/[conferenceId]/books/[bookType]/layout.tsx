"use client";

import { useParams } from "next/navigation";
import { BookNav } from "../../../../../../components/book-nav";
import { isBookKey } from "../../../../../../lib/site-nav";

/** Puts the book's tab bar on every page of that book. */
export default function BookLayout({ children }: { children: React.ReactNode }) {
  const params = useParams<{ conferenceId: string; bookType: string }>();
  return (
    <>
      {isBookKey(params.bookType) && <BookNav book={params.bookType} conferenceId={params.conferenceId} />}
      {children}
    </>
  );
}
