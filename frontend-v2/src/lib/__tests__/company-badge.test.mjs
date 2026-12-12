import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { estimateTextUnits, formatCompanyBadgeLines } from "../company-badge.ts";

describe("formatCompanyBadgeLines", () => {
  it("keeps short, medium, and 9-char single-word company names intact on one line inside 36x36 bounds", () => {
    for (const company of ["Ajio", "Shopsy", "Meesho", "Flipkart", "Reliance", "Microsoft"]) {
      const badge = formatCompanyBadgeLines(company);
      assert.deepEqual(badge.lines, [company]);
      assert.equal(badge.isComplete, true);
      assert.ok(badge.fontSize >= 6.8 && badge.fontSize <= 10.0, `${company} fontSize=${badge.fontSize}`);
      assert.ok(estimateTextUnits(badge.lines[0]) * badge.fontSize <= 31.6, `${company} fits chord`);
    }
  });

  it("stacks multi-word company names completely onto two lines without truncation", () => {
    const amazonIndia = formatCompanyBadgeLines("Amazon India");
    assert.deepEqual(amazonIndia.lines, ["Amazon", "India"]);
    assert.equal(amazonIndia.isComplete, true);
    assert.ok(amazonIndia.fontSize >= 7.8);
    assert.ok(amazonIndia.lineGap >= 8.0);

    const deepMind = formatCompanyBadgeLines("Google DeepMind");
    assert.deepEqual(deepMind.lines, ["Google", "DeepMind"]);
    assert.equal(deepMind.isComplete, true);
    assert.ok(deepMind.fontSize >= 6.4);

    const paloAlto = formatCompanyBadgeLines("Palo Alto Networks");
    assert.deepEqual(paloAlto.lines, ["Palo Alto", "Networks"]);
    assert.equal(paloAlto.isComplete, true);
    for (const line of paloAlto.lines) {
      assert.ok(estimateTextUnits(line) * paloAlto.fontSize <= 30.0);
    }
  });

  it("splits oversized CamelCase or very long single-word names cleanly so glyphs remain legible", () => {
    const crowd = formatCompanyBadgeLines("EnterpriseHub");
    assert.deepEqual(crowd.lines, ["Enterprise", "Hub"]);
    assert.equal(crowd.isComplete, true);
    assert.ok(crowd.fontSize >= 6.0);

    const longWord = formatCompanyBadgeLines("Thunderbolt");
    assert.equal(longWord.lines.length, 2);
    assert.ok(longWord.lines[0].endsWith("-"));
    assert.ok(longWord.fontSize >= 7.0);
  });

  it("strips legal suffixes only for long names and safely clamps extremely long names", () => {
    const legal = formatCompanyBadgeLines("Flipkart Internet Pvt. Ltd.");
    assert.deepEqual(legal.lines, ["Flipkart", "Internet"]);
    assert.ok(legal.fontSize >= 6.8);

    const giant = formatCompanyBadgeLines("International Enterprise Commerce Solutions Group Holdings");
    assert.equal(giant.lines.length, 2);
    assert.ok(giant.fontSize >= 5.4);
    for (const line of giant.lines) {
      assert.ok(estimateTextUnits(line) * giant.fontSize <= 30.2);
    }
  });
});
