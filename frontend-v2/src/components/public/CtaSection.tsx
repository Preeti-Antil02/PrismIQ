import Link from "next/link";

export function CtaSection() {
  return (
    <section className="ps-ref-cta" id="get-started">
      <div className="ps-ref-wrap">
        <div className="ps-ref-cta-box ps-reveal">
          <div>
            <div className="ps-ref-kicker" style={{ color: "#b7aaf2" }}>
              A clearer view starts here
            </div>
            <h2>Bring your competitive landscape into focus.</h2>
            <p>Start tracking the companies and competitors that matter.</p>
          </div>
          <Link className="ps-ref-cta-primary" href="/signup">
            Start tracking <span>↗</span>
          </Link>
        </div>
      </div>
    </section>
  );
}
