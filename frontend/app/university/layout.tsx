"use client";

import { usePathname } from "next/navigation";
import UniversityShell from "../../components/university-shell";

export default function UniversityLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // Public pages: sign-in, registration and the registration payment/status page.
  if (pathname === "/university/login" || pathname.startsWith("/university/register")) return children;
  return <UniversityShell>{children}</UniversityShell>;
}
