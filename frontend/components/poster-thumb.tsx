"use client";

import { useEffect, useRef, useState } from "react";
import { getPosterImage } from "../lib/admin-api";
import { readToken } from "../lib/poster-helpers";
import styles from "./poster-workspace.module.css";

/** Loads the image only once the thumbnail scrolls into view, so long lists stay quick. */
export function Thumb({ conferenceId, posterId, alt, className }: { conferenceId: string; posterId: string; alt: string; className?: string }) {
  const holder = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState("");

  useEffect(() => {
    const node = holder.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const token = readToken();
    if (!token) return;
    let active = true;
    let created = "";
    getPosterImage(conferenceId, posterId, token)
      .then((blob) => {
        if (!active) return;
        created = URL.createObjectURL(blob);
        setUrl(created);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [visible, conferenceId, posterId]);

  return (
    <span className={className ? `${styles.thumb} ${className}` : styles.thumb} ref={holder}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url ? <img src={url} alt={alt} /> : null}
    </span>
  );
}
