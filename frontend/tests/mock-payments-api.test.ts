import { afterEach, describe, expect, it, vi } from "vitest";
import { MOCK_LABEL, simulateMockPayment } from "../lib/subscriptions-api";

describe("development payment simulator client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("labels simulated payments plainly", () => {
    expect(MOCK_LABEL).toBe("TEST / MOCK PAYMENT");
  });

  it.each(["success", "failure", "cancel"] as const)("sends only the registration access, the order and the outcome (%s)", async (outcome) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ outcome: "x", simulated: true, label: MOCK_LABEL, status: {} }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await simulateMockPayment({ reference: "ref-123456789", access_key: "k".repeat(43) }, "mock_order_abc", outcome);
    expect(result.simulated).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/subscriptions\/mock-payments\/simulate$/);
    expect(init.method).toBe("POST");
    // No amount, currency or "paid" flag: the server takes the amount from the plan and decides the result.
    expect(JSON.parse(String(init.body))).toEqual({ reference: "ref-123456789", access_key: "k".repeat(43), order_id: "mock_order_abc", outcome });
  });

  it("surfaces the API's 404 when the simulator is not available", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })));
    await expect(simulateMockPayment({ reference: "ref-123456789", access_key: "k".repeat(43) }, "mock_order_abc", "success")).rejects.toMatchObject({ status: 404 });
  });
});
