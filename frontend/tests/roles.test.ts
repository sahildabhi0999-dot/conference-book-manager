import { describe, expect, it } from "vitest";
import { canDeleteContent, canEditBooks, canManageStaff, roleLabel } from "../lib/roles";

// Mirrors the approved matrix in backend/app/permissions.py.
describe("role helpers follow the permission matrix", () => {
  it.each([
    ["owner", true, true, true],
    ["editor", true, false, false],
    ["viewer", false, false, false],
    [null, false, false, false],
    ["admin", false, false, false],
  ])("%s → edit %s, delete %s, staff %s", (role, edit, del, staff) => {
    expect(canEditBooks(role)).toBe(edit);
    expect(canDeleteContent(role)).toBe(del);
    expect(canManageStaff(role)).toBe(staff);
  });

  it("labels roles", () => {
    expect(roleLabel("editor")).toBe("Editor");
    expect(roleLabel("x")).toBe("Unknown");
  });
});
