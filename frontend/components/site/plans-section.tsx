"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { durationLabel, formatPrice, getPlans, limitLines, MOCK_LABEL, type PlansResponse } from "../../lib/subscriptions-api";
import styles from "./site.module.css";
import { Button } from "@/components/ui/button";

/** Annual plans, loaded from the backend (prices are never hard-coded in the page). */
export function PlansSection() {
  const [data, setData] = useState<PlansResponse | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    getPlans()
      .then((result) => active && setData(result))
      .catch(() => active && setError(true));
    return () => {
      active = false;
    };
  }, []);

  if (error) {
    return (
      <p className={styles.plansState} role="status">
        Plans could not be loaded right now. Refresh the page, or <Link href="/university/register">start your registration</Link> and choose a plan there.
      </p>
    );
  }
  if (!data) {
    return (
      <p aria-live="polite" className={styles.plansState}>
        Loading plans…
      </p>
    );
  }
  if (!data.plans.length) {
    return <p className={styles.plansState}>No plans are open for registration at the moment.</p>;
  }
  const samplePrices = data.plans.some((plan) => plan.is_placeholder);
  return (
    <>
      {samplePrices && (
        <p className={styles.notice} role="note">
          <span>
            <strong>Sample prices.</strong> These figures are placeholders until final pricing is published, and they cannot be charged
            for real. Plan contents and limits are indicative.
          </span>
        </p>
      )}
      <div className={styles.plans}>
        {data.plans.map((plan, index) => (
          <article
            aria-labelledby={`plan-${plan.code}`}
            className={`${styles.plan} ${plan.is_featured ? styles.planFeatured : ""} ${styles[`planTone${plan.is_featured ? 1 : index % 3}`] ?? ""}`}
            key={plan.code}
          >
            <span aria-hidden="true" className={styles.planStrap} />
            <div className={styles.planHead}>
              <span aria-hidden="true" className={styles.planSlot} />
              <h3 className={styles.planName} id={`plan-${plan.code}`}>
                {plan.name}
                {plan.is_featured && <small>Suits most universities</small>}
              </h3>
              <p className={styles.planSummary}>{plan.summary}</p>
            </div>
            <div className={styles.planBody}>
              <p className={styles.price}>
                {formatPrice(plan.price_minor, plan.currency)}
                <span>per year</span>
              </p>
              <p className={styles.planMeta}>
                {durationLabel(plan.duration_months)}, billed once{plan.currency === "INR" ? ". Prices in Indian rupees." : "."}
              </p>
              <ul className={styles.planList}>
                {limitLines(plan.limits).map((line) => (
                  <li className={styles.limit} key={line}>
                    {line}
                  </li>
                ))}
                {plan.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
              {/* The featured plan's card is marigold, so its button is dark. */}
              <Button
                asChild
                className={plan.is_featured ? "border-peacock-950 bg-peacock-950 text-white hover:border-peacock hover:bg-peacock hover:text-white" : undefined}
                size="lg"
              >
                <Link className={styles.button} href={`/university/register?plan=${encodeURIComponent(plan.code)}`}>
                  Choose {plan.name}
                </Link>
              </Button>
            </div>
          </article>
        ))}
      </div>
      <p className={styles.plansFoot}>
        Pay online with UPI, cards or net banking through Razorpay. Your account is activated as soon as the payment is confirmed.
        {!data.payments_enabled && " Online payment is not switched on yet: you can register now and pay when it opens."}
      </p>
      {data.mock_mode && (
        <p className={styles.mockBanner} role="note">
          <strong>{MOCK_LABEL}</strong>
          <span>Development payment simulator is on: checkout is simulated, no money is charged and no payment is a Razorpay payment.</span>
        </p>
      )}
    </>
  );
}
