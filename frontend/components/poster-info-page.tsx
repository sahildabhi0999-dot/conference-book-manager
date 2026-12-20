import type { Conference, FrontMatterMetadata, Poster } from "../lib/admin-api";
import styles from "./poster-info-page.module.css";

const icons = {
  book: "M3 3h4.5A1.5 1.5 0 019 4.5V13M13 3H8.5A1.5 1.5 0 007 4.5V13M3 3v10h4.5M13 3v10H8.5",
  person: "M8 8a3 3 0 100-6 3 3 0 000 6zM2.5 14c0-3 2.5-4.5 5.5-4.5s5.5 1.5 5.5 4.5",
  building: "M2 14h12M3.5 14V6.5L8 3l4.5 3.5V14M6 14v-3h4v3M6 8h1M9 8h1",
  calendar: "M3 4h10v9.5H3zM3 7h10M5.5 2.5v3M10.5 2.5v3",
  pin: "M8 14s4.5-4 4.5-7.5a4.5 4.5 0 10-9 0C3.5 10 8 14 8 14zM8 8.3a1.8 1.8 0 100-3.6 1.8 1.8 0 000 3.6z",
};

function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg aria-hidden="true" className={styles.icon} viewBox="0 0 16 16">
      <path d={icons[name]} />
    </svg>
  );
}

/**
 * The right-hand page of a poster spread. Everything shown comes from the poster's CSV row and the
 * conference record. Sizes are in em, so the parent decides the scale (screen preview or printed page).
 */
export function PosterInfoBody({
  poster,
  position,
  conference,
  meta,
}: {
  poster: Poster;
  position: number;
  conference: Conference;
  meta: FrontMatterMetadata | null;
}) {
  const authors = poster.authors.split(";").map((name) => name.trim()).filter(Boolean);
  return (
    <div className={styles.info}>
      <span className={styles.tag}>Poster {poster.page ?? position}</span>
      <h2>{poster.title}</h2>
      {authors.length > 0 && (
        <p className={styles.row}>
          <Icon name="person" />
          <span>
            {authors.map((name) => (
              <span className={styles.line} key={name}>
                {name}
              </span>
            ))}
          </span>
        </p>
      )}
      {poster.department?.trim() && (
        <p className={styles.row}>
          <Icon name="building" />
          <span>{poster.department}</span>
        </p>
      )}
      {poster.abstract?.trim() && (
        <section>
          <h3>Abstract</h3>
          <p className={styles.abstract}>{poster.abstract}</p>
        </section>
      )}
      <section>
        <h3>Conference details</h3>
        <p className={styles.row}>
          <Icon name="book" />
          <span>
            {conference.title.includes(String(conference.year)) ? conference.title : `${conference.title} ${conference.year}`}
          </span>
        </p>
        {meta?.venue?.trim() && (
          <p className={styles.row}>
            <Icon name="pin" />
            <span>{meta.venue}</span>
          </p>
        )}
        {meta?.date?.trim() && (
          <p className={styles.row}>
            <Icon name="calendar" />
            <span>{meta.date}</span>
          </p>
        )}
      </section>
    </div>
  );
}
