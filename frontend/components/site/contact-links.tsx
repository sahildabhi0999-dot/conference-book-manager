"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getPlans } from "../../lib/subscriptions-api";
import styles from "./site.module.css";
import { Button } from "@/components/ui/button";

/** Contact options. The support address comes from the server (SUPPORT_EMAIL); nothing is invented. */
export function ContactLinks() {
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getPlans()
      .then((data) => active && setEmail(data.support_email))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  return (
    <div>
      <p className={styles.intro} style={{ marginBottom: 22 }}>
        {email
          ? "Planning a large program, paying by invoice, or not sure which plan fits? Write to us and we will help you choose."
          : "Registering takes a few minutes, and your details are kept if you stop before paying. Already a customer? Sign in to your workspace."}
      </p>
      <div className={styles.contactLinks}>
        {/* The contact band is marigold, so its buttons are dark: solid for the main action, outlined for the rest. */}
        {email && (
          <Button asChild className="border-peacock-950 bg-peacock-950 text-white hover:border-peacock hover:bg-peacock hover:text-white" size="lg">
            <a className={styles.button} href={`mailto:${email}`}>
              Email {email}
            </a>
          </Button>
        )}
        <Button asChild className={email ? "border-[1.5px] border-peacock-950 bg-transparent text-peacock-950 hover:bg-peacock-950/10 hover:text-peacock-950" : "border-peacock-950 bg-peacock-950 text-white hover:border-peacock hover:bg-peacock hover:text-white"} size="lg">
          <Link className={email ? styles.buttonQuiet : styles.button} href="/university/register">
            Register your organization
          </Link>
        </Button>
        <Button asChild className="border-[1.5px] border-peacock-950 bg-transparent text-peacock-950 hover:bg-peacock-950/10 hover:text-peacock-950" size="lg" variant="outline">
          <Link className={styles.buttonQuiet} href="/university/login">
            Sign in
          </Link>
        </Button>
      </div>
    </div>
  );
}
