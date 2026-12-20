import Link from "next/link";
import styles from "./site.module.css";
import { Button } from "@/components/ui/button";
import { NavigationMenu, NavigationMenuItem, NavigationMenuLink, NavigationMenuList } from "@/components/ui/navigation-menu";
import { cn } from "@/lib/utils";

export function Wordmark() {
  return (
    <Link className={styles.wordmark} href="/">
      <span aria-hidden="true" className={styles.wordmarkMark}>
        <i />
        <i />
        <i />
      </span>
      ConferenceBookManager
    </Link>
  );
}

/** Header for the public pages. Section links only appear on the landing page. */
export function SiteHeader({ sections = false }: { sections?: boolean }) {
  return (
    <header className={styles.header}>
      <div className={`${styles.wrap} ${styles.headerInner}`}>
        <Wordmark />
        {sections && (
          <NavigationMenu aria-label="Sections" className={styles.nav} viewport={false}>
            <NavigationMenuList className="gap-[26px]">
              {[
                ["#how-it-works", "How it works"],
                ["#plans", "Plans"],
                ["#faq", "Questions"],
              ].map(([href, label]) => (
                <NavigationMenuItem key={href}>
                  <NavigationMenuLink href={href}>{label}</NavigationMenuLink>
                </NavigationMenuItem>
              ))}
            </NavigationMenuList>
          </NavigationMenu>
        )}
        <div className={styles.headerActions}>
          <Link href="/university/login">Sign in</Link>
          <Button asChild variant="default"><Link href={sections ? "#plans" : "/#plans"} className={cn(`${styles.button} ${styles.buttonSmall}`, "text-[15px]")}>
              Choose a plan
            </Link></Button>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className={styles.footer}>
      <div className={styles.wrap}>
        <div className={styles.footerGrid}>
          <div>
            <Wordmark />
            <p>Proceedings and poster books for universities and conference organizers, from accepted papers to a print-ready PDF.</p>
          </div>
          <nav aria-labelledby="footer-product">
            <h2 id="footer-product">Product</h2>
            <ul>
              <li><Link href="/#books">The two books</Link></li>
              <li><Link href="/#how-it-works">How it works</Link></li>
              <li><Link href="/#plans">Plans and pricing</Link></li>
              <li><Link href="/#faq">Questions</Link></li>
            </ul>
          </nav>
          <nav aria-labelledby="footer-accounts">
            <h2 id="footer-accounts">Accounts</h2>
            <ul>
              <li><Link href="/university/login">Sign in to your workspace</Link></li>
              <li><Link href="/university/register">Register your organization</Link></li>
              <li><Link href="/forgot-password">Forgot password</Link></li>
              <li><Link href="/admin/login">Platform administration</Link></li>
            </ul>
          </nav>
        </div>
        <p className={styles.smallPrint}>© {new Date().getFullYear()} ConferenceBookManager. Payments are processed by Razorpay; card and bank details never reach our servers.</p>
      </div>
    </footer>
  );
}
