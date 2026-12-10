const CAPABILITIES = [
  {
    icon: "◎",
    title: "Competitive intelligence",
    description:
      "Understand competitor launches, product changes, positioning, pricing and market movements as they happen.",
  },
  {
    icon: "⌁",
    title: "Strategic impact",
    description:
      "Connect developments to broader patterns. See which changes deserve attention and why they matter.",
  },
  {
    icon: "⌕",
    title: "Research radar",
    description:
      "Track emerging technologies, scientific work and research signals that could shape what comes next.",
  },
];

export function CapabilitiesSection() {
  return (
    <section className="ps-ref-section ps-ref-section-tight-top" id="capabilities">
      <div className="ps-ref-wrap">
        <div className="ps-ref-section-head ps-reveal">
          <div className="ps-ref-kicker">What becomes possible</div>
          <h2>More than collecting updates.</h2>
          <p>
            PrismIQ organizes the outside world into three useful lenses, so teams can move from
            awareness to understanding.
          </p>
        </div>

        <div className="ps-ref-cap-grid">
          {CAPABILITIES.map((cap) => (
            <article className="ps-ref-cap ps-reveal" key={cap.title}>
              <div className="ps-ref-cap-icon">{cap.icon}</div>
              <h3>{cap.title}</h3>
              <p>{cap.description}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
