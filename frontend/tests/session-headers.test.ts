import { afterEach, describe, expect, it, vi } from "vitest";
import { cookieSession, sessionHeaders } from "../lib/admin-api";

describe("session headers", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends a bearer token unchanged (API clients, older sessions)", () => {
    expect(sessionHeaders("abc.def.ghi")).toEqual({ Authorization: "Bearer abc.def.ghi" });
    expect(sessionHeaders(null)).toEqual({});
  });

  it("names the cookie session and adds the CSRF token only for changes", () => {
    vi.stubGlobal("document", { cookie: "other=1; cbm_csrf=tok%2Den; x=2" });
    const marker = cookieSession("university");
    expect(marker).toBe("cookie:university");
    expect(sessionHeaders(marker, "GET")).toEqual({ "X-CBM-Session": "university" });
    expect(sessionHeaders(marker, "delete")).toEqual({ "X-CBM-Session": "university", "X-CSRF-Token": "tok-en" });
  });
});
