import { ContactLinks } from "../components/site/contact-links";
import { ContentsSheet } from "../components/site/contents-sheet";
import { PlansSection } from "../components/site/plans-section";
import { PosterWall } from "../components/site/poster-wall";
import { SiteFooter, SiteHeader } from "../components/site/site-chrome";
import styles from "../components/site/site.module.css";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";

export const metadata = {
  title: "ConferenceBookManager: proceedings books for universities and conference organizers",
  description:
    "Turn accepted papers and posters into a typeset proceedings book with contents, front matter, page numbers and a print-ready PDF. Annual plans for universities and independent organizers.",
};

const STEPS = [
  ["Upload the papers", "Drop in the accepted PDFs or Word files. Titles, authors and abstracts are read from each paper for you to check."],
  ["Review and order", "Correct what the extraction missed, mark papers final and arrange them into sessions or chapters."],
  ["Add the front matter", "Preface, committees and messages, your cover and logos, with a formatting template for the whole volume."],
  ["Check and preview", "Preflight lists anything that would spoil the print. Page through the finished book before it exists."],
  ["Create the PDF", "One print-ready file with contents, running heads and page numbers, built in the background while you work."],
];

type Icon = "upload" | "poster" | "template" | "check" | "clock" | "people" | "sync" | "history";

const FEATURES: [Icon, string, string][] = [
  ["upload", "Paper import", "PDF and Word uploads, size and type checks, and a warning when the same file is uploaded twice."],
  ["poster", "Poster Books", "Import poster images with a CSV of titles and authors; every image is checked before it is accepted."],
  ["template", "Formatting templates", "Margins, type and page numbering set once per book and applied to every page."],
  ["check", "Preflight", "Missing metadata, unprocessed files and unsupported characters are flagged before printing."],
  ["clock", "Background generation", "Large books build in the background with progress you can follow, cancel or retry."],
  ["people", "Staff roles", "Owners, editors and viewers: invite colleagues and decide who may edit, generate or delete."],
  ["sync", "Conference data sync", "Read conferences straight from your institution's database, read-only, with a preview before every sync."],
  ["history", "History and audit log", "Every generated PDF and every important change is recorded with who did it and when."],
];

const ICON_PATHS: Record<Icon, string> = {
  upload: "M12 16V4m0 0-5 5m5-5 5 5M5 20h14",
  poster: "M5 3h14v18H5zM8 7h8M8 11h8M8 15h5",
  template: "M4 4h16v16H4zM4 9h16M9 9v11",
  check: "M4 12l5 5L20 6",
  clock: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z",
  people: "M16 19c0-2.2-1.8-4-4-4s-4 1.8-4 4M12 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM20 18c0-1.7-1.1-3-2.6-3.6M3.9 18c0-1.7 1.1-3 2.6-3.6",
  sync: "M20 11a8 8 0 0 0-14.3-4.9L4 8m0-4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16m0 4v-4h-4",
  history: "M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5M12 8v4l3 2",
};

const REASONS = [
  ["The authors' work stays untouched", "Papers are placed into the book page by page, not retyped, so formulas, figures and references arrive exactly as submitted."],
  ["Nothing goes to print unchecked", "Preflight and a full preview show every page and every problem before the PDF is made, while there is still time to fix it."],
  ["Your data belongs to your institution", "Each organization's conferences, papers and staff are kept separate, and the conference database is only ever read, never changed."],
  ["The last week before the conference gets shorter", "A late paper or a changed order means a new PDF in minutes, with the contents and page numbers already right."],
];

const FAQ = [
  [
    "Do we need to install anything?",
    "No. ConferenceBookManager runs in the browser. Your team signs in, uploads papers and downloads the finished PDF.",
  ],
  [
    "Which files can we upload?",
    "Papers as PDF or Word (.docx); posters as PNG or JPEG with a CSV listing titles, authors and file names. Original files are kept exactly as uploaded.",
  ],
  [
    "Which scripts print correctly?",
    "Latin, Greek and Cyrillic text prints with embedded fonts. Devanagari and Chinese or Japanese text cannot be typeset in the PDF yet; preflight warns you when a book contains them.",
  ],
  [
    "Can an independent conference organizer subscribe?",
    "Yes. Choose “Independent conference organizer” when you register. You get the same workspace, roles and book tools as a university.",
  ],
  [
    "How does payment work?",
    "You pay once a year through Razorpay by UPI, card or net banking. Card and bank details go to Razorpay, never to us. Your account is activated only after our server has confirmed the payment with Razorpay.",
  ],
  [
    "What happens after we pay?",
    "Your organization receives an organization ID and an email with a one-time link to set the owner's password. The link is valid for 72 hours, and you can ask for a new one from your registration page.",
  ],
  [
    "What if the payment fails or we close the window?",
    "Nothing is charged and your registration is kept. Open the link from your confirmation email and pay when you are ready.",
  ],
  [
    "What happens at the end of the year?",
    "Your subscription runs for the period shown on your plan. Your books and files stay in your account; contact us to renew.",
  ],
];

function FeatureIcon({ name }: { name: Icon }) {
  return (
    <svg aria-hidden="true" fill="none" height="22" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" width="22">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

export default function LandingPage() {
  return (
    <div className={styles.site}>
      <a className={styles.skip} href="#main">
        Skip to content
      </a>
      <SiteHeader sections />
      <main id="main">
        <section aria-labelledby="hero-title" className={styles.lpHero}>
          <div className={`${styles.wrap} ${styles.lpHeroGrid}`}>
            <div className={styles.lpHeroCopy}>
              <p className={styles.lpKicker}>Proceedings for universities and conference organizers</p>
              <h1 className={styles.lpTitle} id="hero-title">
                The whole conference, bound in two books.
              </h1>
              <p className={styles.lpLede}>
                Upload the accepted papers and the poster images. ConferenceBookManager typesets a Research Paper Book and a Poster Book for every
                conference, with contents, front matter, running heads and page numbers, ready for print.
              </p>
              <div className={styles.lpActions}>
                <Button asChild variant="default" size="lg"><a href="#plans" className={`${styles.button} ${styles.buttonGold}`}>
                    See annual plans
                  </a></Button>
                <Button asChild className="border-[1.5px] border-white/70 bg-transparent text-white hover:border-white hover:bg-white/10 hover:text-white" size="lg" variant="outline">
                  <a className={styles.lpGhost} href="#how-it-works">
                    How it works
                  </a>
                </Button>
              </div>
            </div>
            <PosterWall animate className={styles.lpWall} label="A poster session wall: nine posters from one conference" />
          </div>
          <div className={styles.wrap}>
            <dl className={styles.lpFacts}>
              <div>
                <dt>Two books</dt>
                <dd>A Research Paper Book and a Poster Book for every conference</dd>
              </div>
              <div>
                <dt>A4 PDF</dt>
                <dd>Print-ready, with contents and page numbers</dd>
              </div>
              <div>
                <dt>Three roles</dt>
                <dd>Owners, editors and viewers for your team</dd>
              </div>
              <div>
                <dt>One payment</dt>
                <dd>A year, by UPI, card or net banking</dd>
              </div>
            </dl>
          </div>
        </section>

        <section aria-labelledby="books-title" className={styles.lpSection} id="books">
          <div className={styles.wrap}>
            <div className={styles.lpHead}>
              <h2 className={styles.lpH2} id="books-title">
                Two books for every conference
              </h2>
              <p className={styles.lpIntro}>
                Proceedings are usually assembled by hand in the last week before a conference. Here both books are built from the files your
                committee already has, and rebuilt whenever something changes.
              </p>
            </div>
            <div className={styles.lpBooks}>
              <article className={`${styles.lpBook} ${styles.lpBookPapers}`}>
                <div aria-hidden="true" className={styles.lpCover}>
                  <span>Proceedings of the</span>
                  <b>National Conference on Sustainable Engineering</b>
                  <em>Research Paper Book, 2026</em>
                </div>
                <div className={styles.lpBookText}>
                  <h3>Research Paper Book</h3>
                  <ul>
                    <li>Front matter: preface, committees and messages, numbered in roman</li>
                    <li>Contents built from your paper order, with authors and starting pages</li>
                    <li>The conference name on every page as a running head</li>
                    <li>Each paper&apos;s original pages fitted to A4, never retyped</li>
                    <li>Continuous page numbers that always match the contents</li>
                  </ul>
                </div>
              </article>
              <article className={`${styles.lpBook} ${styles.lpBookPosters}`}>
                <div aria-hidden="true" className={styles.lpCover}>
                  <span>NCSE 2026</span>
                  <b>Poster Book</b>
                  <i className={styles.lpCoverGrid}>
                    <i />
                    <i />
                    <i />
                    <i />
                    <i />
                    <i />
                  </i>
                  <em>Catalogue of the poster sessions</em>
                </div>
                <div className={styles.lpBookText}>
                  <h3>Poster Book</h3>
                  <ul>
                    <li>Every poster with its title, authors and abstract</li>
                    <li>Ordered by session and department</li>
                    <li>Poster images imported with one CSV of titles and authors</li>
                    <li>Every image checked before it is accepted</li>
                  </ul>
                </div>
              </article>
            </div>
          </div>
        </section>

        <section aria-labelledby="how-title" className={`${styles.lpSection} ${styles.lpProgramme}`} id="how-it-works">
          <div className={`${styles.wrap} ${styles.lpProgrammeGrid}`}>
            <div className={styles.lpHead}>
              <h2 className={styles.lpH2} id="how-title">
                How it works
              </h2>
              <p className={styles.lpIntro}>Five steps, in the order your committee already works. A late paper or a changed order means a new PDF in minutes.</p>
              <div className={styles.lpSheet}>
                <ContentsSheet />
              </div>
            </div>
            <ol className={styles.lpSteps}>
              {STEPS.map(([title, text], index) => (
                <li key={title}>
                  <span aria-hidden="true" className={styles.lpStepNo}>
                    {index + 1}
                  </span>
                  <span>
                    <b>{title}</b>
                    <span>{text}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="features-title" className={styles.lpSection}>
          <div className={styles.wrap}>
            <div className={styles.lpHead}>
              <h2 className={styles.lpH2} id="features-title">
                Included in every plan
              </h2>
              <p className={styles.lpIntro}>Everything a committee needs between the last accepted paper and the printer.</p>
            </div>
            <ul className={styles.lpFeatures}>
              {FEATURES.map(([icon, term, description]) => (
                <li className={styles.lpFeature} key={term}>
                  <span className={styles.lpIcon}>
                    <FeatureIcon name={icon} />
                  </span>
                  <h3>{term}</h3>
                  <p>{description}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section aria-labelledby="why-title" className={`${styles.lpSection} ${styles.lpWhy}`}>
          <div className={styles.wrap}>
            <div className={styles.lpHead}>
              <h2 className={styles.lpH2} id="why-title">
                Why institutions choose it
              </h2>
            </div>
            <div className={styles.lpReasons}>
              {REASONS.map(([title, text]) => (
                <div className={styles.lpReason} key={title}>
                  <h3>{title}</h3>
                  <p>{text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section aria-labelledby="plans-title" className={`${styles.lpSection} ${styles.lpPlans}`} id="plans">
          <div className={styles.wrap}>
            <div className={styles.lpHead}>
              <h2 className={styles.lpH2} id="plans-title">
                Annual plans
              </h2>
              <p className={styles.lpIntro}>
                One payment a year covers your organization. Choose a plan, register your organization, pay securely, and set your password from the
                activation email.
              </p>
            </div>
            <PlansSection />
          </div>
        </section>

        <section aria-labelledby="faq-title" className={styles.lpSection} id="faq">
          <div className={`${styles.wrap} ${styles.lpFaqGrid}`}>
            <div className={styles.lpHead}>
              <h2 className={styles.lpH2} id="faq-title">
                Questions
              </h2>
              <p className={styles.lpIntro}>The short answers. Anything else, write to us.</p>
            </div>
            <Accordion className={styles.faq} type="multiple">
              {FAQ.map(([question, answer]) => (
                <AccordionItem key={question} value={question}>
                  <AccordionTrigger>{question}</AccordionTrigger>
                  <AccordionContent>
                    <p>{answer}</p>
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </div>
        </section>

        <section aria-labelledby="contact-title" className={styles.lpContact}>
          <div className={`${styles.wrap} ${styles.lpContactInner}`}>
            <h2 className={styles.lpH2} id="contact-title">
              Questions before you subscribe?
            </h2>
            <ContactLinks />
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
