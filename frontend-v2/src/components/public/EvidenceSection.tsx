const EVIDENCE_ROWS = [
  { label: "Original source", value: "Company announcement ↗", verified: false },
  { label: "Related signals", value: "3 connected items", verified: false },
  { label: "Consolidated event", value: "Product expansion", verified: false },
  { label: "Analysis", value: "Strategic relevance", verified: false },
  { label: "Evidence status", value: "✓ Source-linked", verified: true },
];

export function EvidenceSection() {
  return (
    <section className="ps-ref-section" id="evidence">
      <div className="ps-ref-wrap ps-ref-evidence">
        <div className="ps-ref-evidence-visual ps-reveal">
          <div className="ps-ref-evidence-top">
            <span>INSIGHT TRACEABILITY</span>
            <span>Example view</span>
          </div>
          <div className="ps-ref-evidence-title">Understand the story behind a signal.</div>
          {EVIDENCE_ROWS.map((row) => (
            <div className="ps-ref-evidence-row" key={row.label}>
              <b>{row.label}</b>
              <span className={row.verified ? "ps-ref-verified" : undefined}>{row.value}</span>
            </div>
          ))}
        </div>

        <div className="ps-ref-evidence-copy ps-reveal">
          <div className="ps-ref-kicker">Grounded in evidence</div>
          <h2>Every conclusion needs context.</h2>
          <p>
            Intelligence is only useful when teams can understand where it came from. PrismIQ is
            designed to connect findings back to source information, so people can inspect the
            evidence behind an event or insight.
          </p>
        </div>
      </div>
    </section>
  );
}
