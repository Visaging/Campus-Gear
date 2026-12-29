import type { Metadata } from "next";
import SiteFooter from "../components/SiteFooter";
import SiteHeader from "../components/SiteHeader";

export const metadata: Metadata = {
  title: "Terms — Campus Gear",
  description:
    "The plain-language terms for using Campus Gear: acceptable use, your content, share links and AI study help.",
};

export default function TermsPage() {
  return (
    <>
      <SiteHeader />
      <main className="container section legal-page" aria-labelledby="legal-title">
        <div className="section-head">
          <p className="label-caps">LEGAL</p>
          <h1 id="legal-title">Terms</h1>
          <p className="legal-updated">Last updated: 29 December 2026</p>
        </div>

        <div className="legal-body">
          <section className="legal-section" aria-labelledby="terms-not-official">
            <h2 id="terms-not-official">Who we are</h2>
            <p>
              Campus Gear is an independent student project. It is not an official Chandigarh
              University or CUIMS product and is not endorsed by the university.
            </p>
          </section>

          <section className="legal-section" aria-labelledby="terms-acceptable">
            <h2 id="terms-acceptable">Acceptable use</h2>
            <ul>
              <li>Use the toolkit for studying, planning and campus life.</li>
              <li>Do not try to break, overload or scrape the service.</li>
              <li>Do not upload someone else&apos;s private data without their permission.</li>
              <li>Use your own CUIMS account when connecting the portal.</li>
            </ul>
          </section>

          <section className="legal-section" aria-labelledby="terms-content">
            <h2 id="terms-content">Your content</h2>
            <p>
              Everything you create stays yours. You give us permission to store it and to show it
              on a share page only when you choose to make a share link. Your uploads are private
              by default.
            </p>
          </section>

          <section className="legal-section" aria-labelledby="terms-share">
            <h2 id="terms-share">Share links</h2>
            <p>
              Anyone who has a share link can open it. A share page shows only the item you shared,
              your display name and a view count — never your CUIMS credentials or other records.
              Think before sharing anything personal.
            </p>
          </section>

          <section className="legal-section" aria-labelledby="terms-ai">
            <h2 id="terms-ai">AI study help</h2>
            <p>
              Scores, grades and tips from AI features are study aids, not guarantees. They can be
              wrong. Check important answers and follow your course material and university rules
              first.
            </p>
          </section>

          <section className="legal-section" aria-labelledby="terms-availability">
            <h2 id="terms-availability">Availability</h2>
            <p>
              The service is provided as-is and may change, pause or be unavailable at any time. We
              try to keep it working, but we do not promise uptime or that data will never be lost.
            </p>
          </section>

          <section className="legal-section" aria-labelledby="terms-changes">
            <h2 id="terms-changes">Changes to these terms</h2>
            <p>
              If these terms change, the date at the top of this page will change too. Continued use
              after a change means you accept the updated terms.
            </p>
          </section>

          <div className="panel-print legal-contact">
            <p className="label-caps">Contact</p>
            <p>
              Questions about these terms? Email{" "}
              <a href="mailto:hello@campusgear.app" className="legal-link">
                hello@campusgear.app
              </a>
              .
            </p>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
