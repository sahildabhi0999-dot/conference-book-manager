import { describe, expect, it } from "vitest";
import { durationLabel, formatPrice, limitLines } from "../lib/subscriptions-api";

describe("subscription display helpers", () => {
  it("formats rupees with Indian digit grouping from paise", () => {
    expect(formatPrice(17999900, "INR")).toBe("₹1,79,999");
    expect(formatPrice(2499950, "INR")).toBe("₹24,999.50");
  });

  it("describes durations", () => {
    expect(durationLabel(12)).toBe("12-month subscription");
    expect(durationLabel(24)).toBe("2-year subscription");
    expect(durationLabel(6)).toBe("6-month subscription");
  });

  it("turns limits into sentences, null meaning unlimited", () => {
    expect(limitLines({ conferences_per_year: 1, staff_seats: null })).toEqual(["Up to 1 conference a year", "Unlimited staff seats"]);
    expect(limitLines({ storage_gb: 50 })).toEqual(["Up to 50 storage gb"]);
  });
});
