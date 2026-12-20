import type { Conference, FormattingTemplateSettings, FrontMatterContent, FrontMatterMetadata, HeaderLogoPosition } from "./admin-api";

/** Defaults and small helpers for the Formatting template editor. Lengths are scaled by the --mm custom property of the page preview. */

export const positions: HeaderLogoPosition[] = ["left", "center", "right"];
export const defaults: FormattingTemplateSettings = {
  page_top: 18,
  page_bottom: 28,
  page_side: 20,
  paper_font_family: "serif",
  paper_title_size: 22,
  paper_body_size: 10,
  paper_line_spacing: 1.5,
  header_on: true,
  header_conf: "",
  header_org: "",
  header_year: "",
  header_rule: true,
  header_logos: true,
  header_left_logo: true,
  header_center_logo: true,
  header_right_logo: true,
  header_logo_size: 16,
  header_left_logo_asset_id: null,
  header_left_logo_asset_name: "",
  header_left_logo_asset_content_type: "",
  header_center_logo_asset_id: null,
  header_center_logo_asset_name: "",
  header_center_logo_asset_content_type: "",
  header_right_logo_asset_id: null,
  header_right_logo_asset_name: "",
  header_right_logo_asset_content_type: "",
  footer_on: true,
  footer_text: "",
  footer_position: "outer",
  footer_rule: true,
  toc_leaders: true,
  toc_numbers: true,
  toc_size: 9,
  cover_title_size: 28,
  cover_text_size: 12,
  cover_text_align: "center",
  cover_overlay: 45,
  cover_image_x: 50,
  cover_image_y: 50,
  cover_image_zoom: 100,
  cover_image_id: null,
  cover_image_name: "",
  cover_image_content_type: "",
};

/** Files are uploaded straight to the server, so these fields are already saved there. */
export const assetKeys: (keyof FormattingTemplateSettings)[] = [
  "cover_image_id",
  "cover_image_name",
  "cover_image_content_type",
  ...positions.flatMap((position) => [
    `header_${position}_logo_asset_id` as keyof FormattingTemplateSettings,
    `header_${position}_logo_asset_name` as keyof FormattingTemplateSettings,
    `header_${position}_logo_asset_content_type` as keyof FormattingTemplateSettings,
  ]),
];

export function pickAssets(source: FormattingTemplateSettings): Partial<FormattingTemplateSettings> {
  const picked: Record<string, unknown> = {};
  for (const key of assetKeys) picked[key] = source[key];
  return picked as Partial<FormattingTemplateSettings>;
}

export type BookType = "research-paper" | "poster";
export type Props = { conference: Conference; conferenceId: string; bookType?: BookType };
export type LogoUrls = Partial<Record<HeaderLogoPosition, string>>;
export type PageKind = "cover" | "title" | "contents" | "paper";
/** One paper or poster of the book, reduced to what the template preview needs. */
export type BookEntry = {
  id: string;
  title: string;
  authors: string[];
  affiliations: string[];
  body: string;
  truncated: boolean;
  number: number;
  posterId?: string;
  department?: string;
};
export type BookData = { front: { fm: FrontMatterContent; meta: FrontMatterMetadata } | null; entries: BookEntry[] };
export type BookPage = { kind: PageKind; entry?: BookEntry; side?: "image" | "info" };
export type Notice = { text: string; tone: "ok" | "error" } | null;

export function logoField(
  position: HeaderLogoPosition,
  field: "id" | "name" | "content_type",
): keyof FormattingTemplateSettings {
  const suffix = field === "id" ? "asset_id" : `asset_${field}`;
  return `header_${position}_logo_${suffix}` as keyof FormattingTemplateSettings;
}

/** Convert points to a length that scales with the on-screen A4 sheet (1 pt = 25.4/72 mm). */
export const pt = (value: number) => `calc(${((value * 25.4) / 72).toFixed(4)} * var(--mm))`;
export const mm = (value: number) => `calc(${value} * var(--mm))`;

export function defaultsFor(conference: Conference): FormattingTemplateSettings {
  return {
    ...defaults,
    header_conf: conference.title,
    header_org: conference.organization || "",
    header_year: String(conference.year),
    footer_text: `${conference.title} ${conference.year}`,
  };
}
