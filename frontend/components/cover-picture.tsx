"use client";

import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/**
 * The cover's background picture, placed like a crop in a design tool.
 *
 * zoom is a percentage of the size that just covers the page (100 = fill the page), and x/y (0-100)
 * choose which part of the picture shows: 0 puts its left/top edge on the page's, 100 its right/bottom
 * edge, 50 centres it. The PDF draws the cover with the same maths (cover_image_box in
 * backend/app/poster_book_pdf.py), so every preview matches the printed book.
 */
export type CoverFrame = { x: number; y: number; zoom: number };

export const DEFAULT_COVER_FRAME: CoverFrame = { x: 50, y: 50, zoom: 100 };
export const COVER_ZOOM_MIN = 100;
export const COVER_ZOOM_MAX = 300;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round1 = (value: number) => Math.round(value * 10) / 10;

type FrameSource = { cover_image_x?: number; cover_image_y?: number; cover_image_zoom?: number } | null | undefined;

/** The picture's frame from template settings (older templates have no frame yet: centred, unzoomed). */
export function coverFrame(settings: FrameSource): CoverFrame {
  return {
    x: clamp(Number(settings?.cover_image_x ?? 50), 0, 100),
    y: clamp(Number(settings?.cover_image_y ?? 50), 0, 100),
    zoom: clamp(Number(settings?.cover_image_zoom ?? 100), COVER_ZOOM_MIN, 400),
  };
}

export function sameFrame(a: CoverFrame, b: CoverFrame): boolean {
  return a.x === b.x && a.y === b.y && a.zoom === b.zoom;
}

/** Where the picture lands on a w x h page, in the page's own units. */
export function coverBox(natural: { width: number; height: number }, w: number, h: number, frame: CoverFrame) {
  const scale = Math.max(w / natural.width, h / natural.height) * (frame.zoom / 100);
  const width = natural.width * scale;
  const height = natural.height * scale;
  return { left: (w - width) * (frame.x / 100), top: (h - height) * (frame.y / 100), width, height };
}

function imageStyle(frame: CoverFrame): CSSProperties {
  const origin = `${frame.x}% ${frame.y}%`;
  return {
    position: "absolute",
    inset: 0,
    display: "block",
    width: "100%",
    height: "100%",
    maxWidth: "none",
    objectFit: "cover",
    objectPosition: origin,
    // Scaling about the same point keeps that share of the overflow: left = (W - zoom * w) * x%.
    transform: frame.zoom === 100 ? undefined : `scale(${frame.zoom / 100})`,
    transformOrigin: origin,
    userSelect: "none",
    pointerEvents: "none",
  };
}

type CoverPictureProps = {
  src: string;
  /** Darkening over the picture, 0-85 (percent), so the cover text stays readable. */
  overlay: number;
  frame: CoverFrame;
  className?: string;
};

/**
 * Draws the picture behind the cover's text. Put it as the first child of the cover page and give
 * the page the `cbm-cover-host` class (position: relative + isolation, see globals.css).
 */
export function CoverPicture({ src, overlay, frame, className }: CoverPictureProps) {
  return (
    <span aria-hidden="true" className={cn("cbm-cover-picture", className)} data-cover-picture="">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img alt="" decoding="async" draggable={false} src={src} style={imageStyle(frame)} />
      {overlay > 0 && <span className="cbm-cover-shade" style={{ background: `rgba(0,0,0,${overlay / 100})` }} />}
    </span>
  );
}

/** The picture's natural size, once it has loaded (null until then). */
export function useNaturalSize(src: string) {
  const [size, setSize] = useState<{ src: string; width: number; height: number } | null>(null);
  useEffect(() => {
    if (!src) return;
    let alive = true;
    const image = new Image();
    image.onload = () => {
      if (alive && image.naturalWidth > 0 && image.naturalHeight > 0) {
        setSize({ src, width: image.naturalWidth, height: image.naturalHeight });
      }
    };
    image.src = src;
    return () => {
      alive = false;
    };
  }, [src]);
  return size && size.src === src ? size : null;
}

type Ghost = { left: number; top: number; width: number; height: number; hole: DOMRect };

/**
 * Drag-to-move and ctrl/⌘ + wheel (or trackpad pinch) to zoom the cover picture, as in a design
 * tool. While dragging, the parts of the picture outside the page show faintly around it.
 * Spread `hostProps` on the cover page element and render `ghost` anywhere.
 */
export function useCoverAdjust({
  src,
  enabled,
  frame,
  onChange,
}: {
  src: string;
  enabled: boolean;
  frame: CoverFrame;
  onChange: (frame: CoverFrame) => void;
}) {
  const natural = useNaturalSize(enabled ? src : "");
  const hostRef = useRef<HTMLElement | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const hostCallback = useCallback((node: HTMLElement | null) => {
    hostRef.current = node;
    setHost(node);
  }, []);
  const drag = useRef<{ id: number; x: number; y: number; frame: CoverFrame } | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const latest = useRef({ frame, onChange, natural });
  useLayoutEffect(() => {
    latest.current = { frame, onChange, natural };
  });

  const ghostFor = useCallback((next: CoverFrame): Ghost | null => {
    const host = hostRef.current;
    const size = latest.current.natural;
    if (!host || !size) return null;
    const rect = host.getBoundingClientRect();
    const box = coverBox(size, rect.width, rect.height, next);
    return { left: rect.left + box.left, top: rect.top + box.top, width: box.width, height: box.height, hole: rect };
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!enabled || !natural || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, frame };
    setGhost(ghostFor(frame));
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const start = drag.current;
    const host = hostRef.current;
    if (!start || start.id !== event.pointerId || !host || !natural) return;
    const rect = host.getBoundingClientRect();
    const box = coverBox(natural, rect.width, rect.height, start.frame);
    const spareX = box.width - rect.width;
    const spareY = box.height - rect.height;
    // Dragging right shows more of the picture's left side, so x falls.
    const next: CoverFrame = {
      zoom: start.frame.zoom,
      x: spareX > 0.5 ? round1(clamp(start.frame.x - ((event.clientX - start.x) / spareX) * 100, 0, 100)) : start.frame.x,
      y: spareY > 0.5 ? round1(clamp(start.frame.y - ((event.clientY - start.y) / spareY) * 100, 0, 100)) : start.frame.y,
    };
    if (!sameFrame(next, latest.current.frame)) onChange(next);
    setGhost(ghostFor(next));
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setGhost(null);
  };

  // A wheel listener must be non-passive to stop the browser zooming the whole page.
  useEffect(() => {
    if (!host || !enabled) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const { frame: current, onChange: change } = latest.current;
      const zoom = round1(clamp(current.zoom * Math.exp(-event.deltaY / 300), COVER_ZOOM_MIN, COVER_ZOOM_MAX));
      if (zoom !== current.zoom) change({ ...current, zoom });
    };
    host.addEventListener("wheel", onWheel, { passive: false });
    return () => host.removeEventListener("wheel", onWheel);
  }, [host, enabled]);

  const ghostLayer =
    ghost && typeof document !== "undefined"
      ? createPortal(
          <span
            aria-hidden="true"
            className="cbm-cover-ghost"
            style={{
              left: ghost.left,
              top: ghost.top,
              width: ghost.width,
              height: ghost.height,
              backgroundImage: `url("${src}")`,
              // Only the parts outside the page: the page itself keeps showing the real cover.
              clipPath: `path(evenodd, "M0 0H${ghost.width}V${ghost.height}H0Z M${ghost.hole.left - ghost.left} ${
                ghost.hole.top - ghost.top
              }h${ghost.hole.width}v${ghost.hole.height}h${-ghost.hole.width}Z")`,
            }}
          />,
          document.body,
        )
      : null;

  return {
    ready: enabled && Boolean(natural),
    dragging: ghost !== null,
    ghost: ghostLayer,
    hostProps: enabled
      ? {
          ref: hostCallback,
          onPointerDown,
          onPointerMove,
          onPointerUp: endDrag,
          onPointerCancel: endDrag,
          "data-cover-adjust": ghost ? "dragging" : "ready",
        }
      : { ref: hostCallback },
  };
}
