import { describe, expect, it } from "vitest";
import { coverBox, coverFrame, DEFAULT_COVER_FRAME } from "../components/cover-picture";

// Same cases as test_cover_image_box_matches_the_preview_maths (backend/tests/test_poster_book_pdf.py):
// the preview and the PDF must put the picture in the same place.
describe("cover picture maths", () => {
  const wide = { width: 1000, height: 500 };

  it("covers the page and centres the picture by default", () => {
    expect(coverBox(wide, 100, 200, DEFAULT_COVER_FRAME)).toEqual({ left: -150, top: 0, width: 400, height: 200 });
  });

  it("moves to either edge and zooms around the chosen point", () => {
    expect(coverBox(wide, 100, 200, { x: 0, y: 50, zoom: 100 }).left).toBeCloseTo(0);
    expect(coverBox(wide, 100, 200, { x: 100, y: 50, zoom: 100 }).left).toBe(-300);
    expect(coverBox(wide, 100, 200, { x: 50, y: 0, zoom: 200 })).toMatchObject({ left: -350, width: 800, height: 400 });
    expect(coverBox(wide, 100, 200, { x: 50, y: 0, zoom: 200 }).top).toBeCloseTo(0);
    expect(coverBox(wide, 100, 200, { x: 50, y: 100, zoom: 200 }).top).toBe(-200);
  });

  it("reads older templates without a frame as centred and unzoomed", () => {
    expect(coverFrame({})).toEqual(DEFAULT_COVER_FRAME);
    expect(coverFrame({ cover_image_x: -5, cover_image_y: 120, cover_image_zoom: 20 })).toEqual({ x: 0, y: 100, zoom: 100 });
  });
});
