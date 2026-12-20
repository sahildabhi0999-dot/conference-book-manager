import styles from "./site.module.css";

const ENTRIES = [
  { title: "Preface", authors: "", folio: "ix" },
  { title: "Low-resource speech recognition for Marathi", authors: "S. Kulkarni, A. Joshi", folio: "1" },
  { title: "Grid stability under renewable load", authors: "R. Iyer, M. Fernandes", folio: "9" },
  { title: "Federated learning across district hospitals", authors: "P. Nair", folio: "17" },
  { title: "Low-cost sensors for groundwater monitoring", authors: "K. Bose, T. Ahmed", folio: "26" },
  { title: "Poster abstracts", authors: "", folio: "34" },
];

/**
 * The hero illustration: the contents page of a proceedings volume, with a proofreader's marks in
 * the margin. Entries settle in order on load (one orchestrated moment; off with reduced motion).
 * Decorative: the same information is in the page copy.
 */
export function ContentsSheet() {
  return (
    <figure aria-hidden="true" className={styles.sheet} style={{ margin: 0 }}>
      <div className={styles.runningHead}>
        <span>Proceedings of the National Conference on Sustainable Engineering</span>
        <span>2026</span>
      </div>
      <p className={styles.contentsTitle}>Contents</p>
      <ol className={styles.toc}>
        {ENTRIES.map((entry, index) => (
          <li className={styles.tocItem} key={entry.title} style={{ ["--i" as string]: index }}>
            <span className={styles.tocTitle} style={entry.authors ? undefined : { fontStyle: "italic" }}>
              {entry.title}
            </span>
            <span className={styles.leader} style={{ ["--i" as string]: index }} />
            <span className={styles.folio}>{entry.folio}</span>
            {entry.authors && <small className={styles.tocAuthors}>{entry.authors}</small>}
            {index === 2 && (
              <span className={`${styles.mark} ${styles.markTick}`}>
                <svg className={styles.markSvg} height="22" viewBox="0 0 22 22" width="22">
                  <path d="M4 12 L9 17 L18 5" />
                </svg>
              </span>
            )}
            {index === 4 && (
              <span className={`${styles.mark} ${styles.markNote}`}>
                <svg className={styles.markSvg} height="18" style={{ verticalAlign: "middle", marginRight: 6 }} viewBox="0 0 26 18" width="26">
                  <path d="M24 9 H4 M10 3 L4 9 L10 15" />
                </svg>
                <span className={styles.markText}>fonts embedded</span>
              </span>
            )}
          </li>
        ))}
      </ol>
      <div className={styles.sheetFoot}>
        <span>Preflight: 48 papers, 0 problems</span>
        <b>Ready for print</b>
      </div>
    </figure>
  );
}

/** A two-page spread with the parts of a research paper book keyed to the list beside it. */
export function BookSpread() {
  const ink = "#14213d";
  const proof = "#c2271b";
  const line = "#d9ddd6";
  const text = "#9aa3b2";
  const key = (x: number, y: number, label: string) => (
    <g>
      <circle cx={x} cy={y} fill="#fff" r="13" stroke={proof} strokeWidth="1.6" />
      <text fill={proof} fontFamily="Hanken Grotesk Variable, Arial, sans-serif" fontSize="13" fontWeight="600" textAnchor="middle" x={x} y={y + 4.5}>
        {label}
      </text>
    </g>
  );
  const lines = (x: number, y: number, count: number, width: number) =>
    Array.from({ length: count }, (_, i) => <rect fill={line} height="4" key={i} width={i % 4 === 3 ? width * 0.6 : width} x={x} y={y + i * 12} />);
  return (
    <svg aria-labelledby="spread-title" className={styles.spread} role="img" viewBox="0 0 640 430">
      <title id="spread-title">A two-page spread of a research paper book: the contents page on the left and the first page of a paper on the right, with a stamped running head and page number.</title>
      <rect fill="#e9ece6" height="392" rx="2" width="604" x="18" y="24" />
      <rect fill="#fff" height="380" stroke={line} width="296" x="24" y="18" />
      <rect fill="#fff" height="380" stroke={line} width="296" x="320" y="18" />
      <line stroke="#c9cec5" strokeWidth="2" x1="320" x2="320" y1="18" y2="398" />
      {/* left page: front matter / contents */}
      <text fill={ink} fontFamily="Newsreader Variable, Georgia, serif" fontSize="26" x="52" y="78">Contents</text>
      {[0, 1, 2, 3, 4, 5, 6].map((i) => (
        <g key={i}>
          <rect fill={i === 0 ? text : line} height="5" width={i % 3 === 0 ? 150 : 176} x="52" y={104 + i * 34} />
          <line stroke={text} strokeDasharray="1 5" x1={i % 3 === 0 ? 208 : 234} x2="276" y1="108" y2="108" transform={`translate(0 ${i * 34})`} />
          <text fill={ink} fontFamily="Newsreader Variable, Georgia, serif" fontSize="13" textAnchor="end" x="292" y={110 + i * 34}>{[1, 9, 17, 26, 34, 41, 49][i]}</text>
        </g>
      ))}
      <text fill={text} fontFamily="Newsreader Variable, Georgia, serif" fontSize="12" textAnchor="middle" x="172" y="382">v</text>
      {/* right page: a paper with stamped running head and folio */}
      <line stroke={ink} x1="348" x2="590" y1="52" y2="52" />
      <text fill={text} fontFamily="Newsreader Variable, Georgia, serif" fontSize="11" fontStyle="italic" x="348" y="44">Proceedings · Sustainable Engineering 2026</text>
      <rect fill={ink} height="8" width="210" x="348" y="82" />
      <rect fill={ink} height="8" width="150" x="348" y="98" />
      <rect fill={text} height="5" width="120" x="348" y="122" />
      <rect fill={text} height="5" width="170" x="348" y="134" />
      {lines(348, 162, 8, 240)}
      {lines(348, 268, 8, 240)}
      <text fill={ink} fontFamily="Newsreader Variable, Georgia, serif" fontSize="13" textAnchor="middle" x="469" y="382">9</text>
      {key(172, 352, "1")}
      {key(168, 70, "2")}
      {key(616, 52, "3")}
      {key(616, 200, "4")}
      {key(500, 382, "5")}
    </svg>
  );
}
