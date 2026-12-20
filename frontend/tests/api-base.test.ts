import { afterEach, describe, expect, it, vi } from "vitest";
import { apiBaseUrl } from "../lib/admin-api";

describe("API address", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("uses the configured address (all production builds set it)", () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://books.example.edu/api/");
    vi.stubGlobal("window", { location: { hostname: "localhost" } });
    expect(apiBaseUrl()).toBe("https://books.example.edu/api");
  });

  it.each(["localhost", "127.0.0.1"])("without one, calls port 8000 on the page's own host name (%s), so the session cookie is same-site", (hostname) => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "");
    vi.stubGlobal("window", { location: { hostname } });
    expect(apiBaseUrl()).toBe(`http://${hostname}:8000`);
  });

  it("falls back to 127.0.0.1 outside the browser", () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "");
    expect(apiBaseUrl()).toBe("http://127.0.0.1:8000");
  });
});
