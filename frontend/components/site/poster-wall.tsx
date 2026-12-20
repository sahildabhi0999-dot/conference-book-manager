/** A poster-session wall: the visual signature of the site (landing hero, sign-in pages, workspace home).
 *  Purely illustrative: sample poster titles, drawn with CSS. Styles live in app/poster-session.css. */

type Art = "sun" | "bars" | "pulse" | "grid" | "signal" | "well" | "leaf" | "dome" | "lines";
type Poster = { title: string; authors: string; tone: "white" | "marigold" | "sky" | "mint" | "cream" | "coral"; art: Art; tilt: number };

const POSTERS: Poster[] = [
  { title: "Solar dryers for small farms", authors: "P. Deshmukh, R. Shah", tone: "white", art: "sun", tilt: -2 },
  { title: "Monsoon flood prediction from satellite data", authors: "A. Menon", tone: "marigold", art: "bars", tilt: 1.5 },
  { title: "A phone-based ECG for rural clinics", authors: "N. Rao, K. Pillai", tone: "sky", art: "pulse", tilt: -1 },
  { title: "Bamboo-reinforced concrete beams", authors: "S. Bhat", tone: "mint", art: "grid", tilt: 2 },
  { title: "Signal timing at busy junctions", authors: "V. Kale, T. Gokhale", tone: "white", art: "signal", tilt: -1.5 },
  { title: "Water quality sensing in village wells", authors: "M. Iqbal", tone: "cream", art: "well", tilt: 1 },
  { title: "Leaf images for early crop disease alerts", authors: "J. Thomas, D. Roy", tone: "sky", art: "leaf", tilt: -2.5 },
  { title: "Biogas from campus canteen waste", authors: "H. Patel", tone: "coral", art: "dome", tilt: 1.5 },
  { title: "Indoor air quality in classrooms", authors: "L. Fernandes", tone: "marigold", art: "lines", tilt: -1 },
];

function PosterArt({ art }: { art: Art }) {
  switch (art) {
    case "sun":
      return <span className="pw-art pw-art-sun" />;
    case "bars":
      return (
        <span className="pw-art pw-art-bars">
          <i style={{ height: "35%" }} />
          <i style={{ height: "60%" }} />
          <i style={{ height: "85%" }} />
          <i style={{ height: "50%" }} />
        </span>
      );
    case "pulse":
      return (
        <svg className="pw-art" preserveAspectRatio="none" viewBox="0 0 100 40">
          <path d="M0 22h28l6-15 8 28 7-17h51" fill="none" stroke="currentColor" strokeWidth="3" />
        </svg>
      );
    case "grid":
      return (
        <span className="pw-art pw-art-grid">
          <i />
          <i />
          <i />
          <i />
        </span>
      );
    case "signal":
      return (
        <span className="pw-art pw-art-signal">
          <i />
          <i />
          <i />
        </span>
      );
    case "well":
      return <span className="pw-art pw-art-well" />;
    case "leaf":
      return <span className="pw-art pw-art-leaf" />;
    case "dome":
      return <span className="pw-art pw-art-dome" />;
    default:
      return (
        <span className="pw-art pw-art-lines">
          <i />
          <i style={{ width: "80%" }} />
          <i style={{ width: "60%" }} />
        </span>
      );
  }
}

export function PosterWall({ count = 9, animate = false, label, className = "" }: { count?: number; animate?: boolean; label?: string; className?: string }) {
  const posters = POSTERS.slice(0, count);
  return (
    <div
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={`pw${animate ? " pw-animate" : ""} ${className}`.trim()}
      role={label ? "img" : undefined}
    >
      {posters.map((poster, index) => (
        <div className="pw-slot" key={poster.title} style={{ transform: `rotate(${poster.tilt}deg)` }}>
          <div className={`pw-poster pw-${poster.tone}`} style={animate ? { animationDelay: `${index * 70}ms` } : undefined}>
            <span className="pw-pin" />
            <b>{poster.title}</b>
            <small>{poster.authors}</small>
            <PosterArt art={poster.art} />
          </div>
        </div>
      ))}
    </div>
  );
}
