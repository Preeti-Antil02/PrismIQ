const INSIGHTS = [
  {
    icon: "↗",
    title: "Product positioning is shifting",
    description: "Related product announcements point to a new focus on enterprise workflows.",
    pill: "Emerging theme",
  },
  {
    icon: "⌁",
    title: "A notable market development",
    description: "Multiple source signals consolidated into one trackable event.",
    pill: "Event",
  },
  {
    icon: "⌕",
    title: "Research activity is accelerating",
    description: "New work suggests an area worth monitoring for future impact.",
    pill: "Research",
  },
  {
    icon: "◇",
    title: "Review the strategic implication",
    description: "Understand why this change matters and what response may be useful.",
    pill: "Action",
  },
];

export function OutputSection() {
  return (
    <section className="ps-ref-section ps-ref-output-section" id="intelligence">
      <div className="ps-ref-wrap ps-ref-output-layout">
        <div className="ps-ref-output-copy ps-reveal">
          <div className="ps-ref-kicker">The output</div>
          <h2>Clarity, not another feed.</h2>
          <p>
            Instead of asking your team to scan endless updates, PrismIQ organizes developments into
            meaningful events, emerging themes and clear strategic implications.
          </p>
          <p>
            The result is a more useful picture of the landscape — with the context to understand
            what changed and the evidence to explore it further.
          </p>
          <a className="ps-ref-text-link" href="#get-started">
            See what matters <span>→</span>
          </a>
        </div>

        <div className="ps-ref-output-list ps-reveal">
          {INSIGHTS.map((item) => (
            <div className="ps-ref-insight" key={item.title}>
              <div className="ps-ref-insight-icon">{item.icon}</div>
              <div>
                <h4>{item.title}</h4>
                <p>{item.description}</p>
              </div>
              <span className="ps-ref-pill">{item.pill}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
