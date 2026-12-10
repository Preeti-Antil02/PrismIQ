const SOURCES = [
  { icon: "N", title: "News & media", subtitle: "Announcements · coverage" },
  { icon: "W", title: "Websites", subtitle: "Company · product pages" },
  { icon: "⌘", title: "GitHub", subtitle: "Releases · repositories" },
  { icon: "R", title: "Research", subtitle: "Papers · emerging tech" },
  { icon: "↗", title: "Hiring", subtitle: "Roles · team signals" },
  { icon: "$", title: "Pricing", subtitle: "Plans · positioning" },
];

const OUTPUTS = [
  {
    title: "Signals",
    description: "Individual pieces of information, captured with source context.",
  },
  {
    title: "Events",
    description: "Related signals consolidated into meaningful developments.",
  },
  {
    title: "Insights & actions",
    description: "Patterns, implications and recommended next steps.",
  },
];

const PROCESS_STEPS = [
  { no: "01 / COLLECT", title: "Gather signals", desc: "Monitor relevant sources across the digital landscape." },
  { no: "02 / FILTER", title: "Reduce noise", desc: "Separate useful developments from repetitive information." },
  { no: "03 / CONNECT", title: "Consolidate events", desc: "Bring related signals together with their context." },
  { no: "04 / ANALYZE", title: "Find meaning", desc: "Identify patterns, changes and potential implications." },
  { no: "05 / SYNTHESIZE", title: "Guide action", desc: "Turn findings into evidence-backed recommendations." },
];

export function HowItWorksRefSection() {
  return (
    <section className="ps-ref-section" id="how-it-works">
      <div className="ps-ref-wrap">
        <div className="ps-ref-section-head ps-reveal">
          <div className="ps-ref-kicker">From scattered to structured</div>
          <h2>
            Different sources.
            <br />
            One intelligence layer.
          </h2>
          <p>
            Competitive signals live across websites, product updates, research, hiring pages and
            more. PrismIQ connects those fragments into a coherent view of what is changing.
          </p>
        </div>

        <div className="ps-ref-flow-card ps-reveal">
          <div className="ps-ref-flow-head">
            <strong>How information becomes intelligence</strong>
            <span className="ps-ref-live-tag">● Connected workflow</span>
          </div>

          <div className="ps-ref-flow-grid">
            <div className="ps-ref-sources">
              {SOURCES.map((src) => (
                <div className="ps-ref-source" key={src.title}>
                  <span className="ps-ref-source-icon">{src.icon}</span>
                  <div>
                    <b>{src.title}</b>
                    <small>{src.subtitle}</small>
                  </div>
                </div>
              ))}
            </div>

            <div className="ps-ref-middle">
              <div className="ps-ref-flow-arrow" />
              <svg className="ps-ref-mini-prism" viewBox="0 0 100 120" aria-hidden="true">
                <defs>
                  <linearGradient id="refMiniPrismGrad" x1="0" y1="0" x2="1" y2="1">
                    <stop stopColor="#fff" />
                    <stop offset="1" stopColor="#b7aaf2" stopOpacity=".35" />
                  </linearGradient>
                </defs>
                <polygon
                  points="50,8 5,108 95,108"
                  fill="url(#refMiniPrismGrad)"
                  stroke="#9c8fe3"
                  strokeWidth="1.5"
                />
                <path
                  d="M50 8 L50 108 L95 108"
                  fill="#b5a9ed"
                  fillOpacity=".16"
                  stroke="#fff"
                />
              </svg>
              <span>PrismIQ engine</span>
            </div>

            <div className="ps-ref-outputs">
              {OUTPUTS.map((out) => (
                <div className="ps-ref-output" key={out.title}>
                  <b>{out.title}</b>
                  <small>{out.description}</small>
                </div>
              ))}
            </div>
          </div>

          <div className="ps-ref-flow-footer">
            <span>
              <b>INPUT</b> Distributed information
            </span>
            <span>
              <b>PROCESS</b> Collect · Filter · Connect · Analyze
            </span>
            <span>
              <b>OUTPUT</b> Organized intelligence
            </span>
          </div>
        </div>

        <div className="ps-ref-process ps-reveal">
          {PROCESS_STEPS.map((step) => (
            <div className="ps-ref-process-step" key={step.no}>
              <div className="ps-ref-step-no">{step.no}</div>
              <h3>{step.title}</h3>
              <p>{step.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
