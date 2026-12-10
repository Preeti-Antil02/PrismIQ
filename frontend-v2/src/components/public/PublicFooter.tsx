import Link from "next/link";

export function PublicFooter() {
  return (
    <footer className="ps-ref-wrap ps-ref-footer">
      <span>© 2026 PrismIQ. Competitive intelligence, connected.</span>
      <div className="ps-ref-footer-links">
        <a href="#how-it-works">How it works</a>
        <a href="#capabilities">Capabilities</a>
        <Link href="/app">Open app ↗</Link>
      </div>
    </footer>
  );
}
