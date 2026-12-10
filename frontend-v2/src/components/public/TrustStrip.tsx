export function TrustStrip() {
  const sources = [
    "News & media",
    "Company websites",
    "GitHub",
    "Research",
    "Hiring",
    "Pricing",
  ];

  return (
    <div className="ps-ref-trust">
      <div className="ps-ref-wrap ps-ref-trust-inner">
        <span>CONNECTING SIGNALS FROM ACROSS THE LANDSCAPE</span>
        <div className="ps-ref-source-names">
          {sources.map((name) => (
            <span key={name}>{name}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
