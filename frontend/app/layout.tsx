import type { Metadata } from "next";
// Self-hosted typefaces (no third-party font requests, so the CSP stays strict).
// Interface: Rozha One for display headings and Hind for everything else, both by the Indian Type Foundry.
// Newsreader and Hanken Grotesk stay for the book-page renderings, which mirror the printed PDF.
import "@fontsource/rozha-one/400.css";
import "@fontsource/hind/400.css";
import "@fontsource/hind/500.css";
import "@fontsource/hind/600.css";
import "@fontsource/hind/700.css";
import "@fontsource-variable/newsreader/opsz.css";
import "@fontsource-variable/newsreader/opsz-italic.css";
import "@fontsource-variable/hanken-grotesk/index.css";
import "./globals.css";
import "./theme.css";
import "./poster-session.css";
import "./ui.css";

export const metadata: Metadata = { title: "ConferenceBookManager", description: "Secure conference book management" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
