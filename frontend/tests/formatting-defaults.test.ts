import { describe, expect, it } from "vitest";
import { assetKeys, defaults, defaultsFor, logoField, mm, pickAssets, positions, pt } from "../lib/formatting-defaults";
import type { Conference } from "../lib/admin-api";

describe("unit helpers", () => {
  it("converts points and millimetres to the preview scale", () => {
    expect(pt(72)).toBe("calc(25.4000 * var(--mm))");
    expect(mm(20)).toBe("calc(20 * var(--mm))");
  });
});

describe("logo and asset fields", () => {
  it("names the logo asset fields per position", () => {
    expect(logoField("left", "id")).toBe("header_left_logo_asset_id");
    expect(logoField("right", "content_type")).toBe("header_right_logo_asset_content_type");
    expect(positions).toEqual(["left", "center", "right"]);
  });

  it("picks only the uploaded-file fields", () => {
    const picked = pickAssets({ ...defaults, cover_image_id: "c1", header_left_logo_asset_id: "l1", page_top: 99 });
    expect(Object.keys(picked).sort()).toEqual([...assetKeys].sort());
    expect(picked.cover_image_id).toBe("c1");
    expect(picked.header_left_logo_asset_id).toBe("l1");
    expect("page_top" in picked).toBe(false);
  });
});

describe("defaultsFor", () => {
  it("fills header and footer text from the conference", () => {
    const conference = { title: "ICCIT", year: 2026, organization: "RIT" } as unknown as Conference;
    expect(defaultsFor(conference)).toMatchObject({ header_conf: "ICCIT", header_org: "RIT", header_year: "2026", footer_text: "ICCIT 2026" });
    expect(defaultsFor({ ...conference, organization: null } as unknown as Conference).header_org).toBe("");
  });
});
