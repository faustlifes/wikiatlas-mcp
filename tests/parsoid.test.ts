import { describe, expect, it } from "vitest";
import { parseParsoidHtml } from "../src/parser/parsoid.js";

const SAMPLE_PARSOID_HTML = `<!DOCTYPE html>
<html>
  <body>
    <section data-mw-section-id="0">
      <table class="ambox">
        <tr><td class="mbox-text">This article needs additional citations for verification.</td></tr>
      </table>
      <table class="infobox">
        <tr><th>Founded</th><td>1991<sup class="reference">[1]</sup></td></tr>
        <tr><th>Creator</th><td>Guido van Rossum</td></tr>
      </table>
      <p>Python is a high-level programming language.<sup class="reference">[1]</sup></p>
      <p>It emphasizes code readability.<sup class="noprint">[citation needed]</sup></p>
    </section>
    <section data-mw-section-id="1">
      <h2 id="History">History</h2>
      <p>Python was conceived in the late 1980s.<sup class="reference">[2]</sup></p>
      <table class="wikitable">
        <caption>Major Releases</caption>
        <tr><th>Version</th><th>Year</th></tr>
        <tr><td>2.0</td><td>2000</td></tr>
        <tr><td>3.0</td><td>2008</td></tr>
      </table>
    </section>
    <section data-mw-section-id="2">
      <h2 id="References">References</h2>
      <ol class="references">
        <li id="cite_note-1"><span class="mw-cite-backlink">^</span> <a href="https://docs.python.org/3/">Python Documentation</a></li>
        <li id="cite_note-2"><span class="mw-cite-backlink">^</span> History of Python <a href="https://doi.org/10.1000/xyz123">DOI</a></li>
        <li id="cite_note-3"><span class="mw-cite-backlink">^</span> Unused reference <a href="https://example.org/unused">Unused</a></li>
      </ol>
    </section>
  </body>
</html>`;

describe("parseParsoidHtml", () => {
  it("extracts infobox, outline, tables, and trust signals", () => {
    const { structure } = parseParsoidHtml(SAMPLE_PARSOID_HTML);

    expect(structure.infobox).toEqual({
      Founded: "1991",
      Creator: "Guido van Rossum",
    });

    expect(structure.trust.citationNeededCount).toBe(1);
    expect(structure.trust.banners[0]).toContain("additional citations");

    expect(structure.outline.map((s) => s.heading)).toEqual(["Lead", "History", "References"]);
    expect(structure.outline[1]?.tableCount).toBe(1);
    expect(structure.tables).toHaveLength(1);
    expect(structure.tables[0]?.headers).toEqual(["Version", "Year"]);
    expect(structure.tables[0]?.rows).toEqual([
      ["2.0", "2000"],
      ["3.0", "2008"],
    ]);
  });

  it("reads targeted sections and resolves only citations present in the slice", () => {
    const { readSlice } = parseParsoidHtml(SAMPLE_PARSOID_HTML);

    const historySlice = readSlice({
      sections: ["History"],
      includeCitations: true,
      includeTables: true,
    });

    expect(historySlice.content).toContain("## History");
    expect(historySlice.content).toContain("[2]");
    expect(historySlice.content).toContain("| Version | Year |");
    expect(historySlice.content).not.toContain("high-level programming language");
    expect(historySlice.references).toHaveLength(1);
    expect(historySlice.references[0]?.number).toBe(2);
    expect(historySlice.references[0]?.doi).toBe("10.1000/xyz123");
  });

  it("supports tablesOnly mode and maxChars pagination", () => {
    const { readSlice } = parseParsoidHtml(SAMPLE_PARSOID_HTML);

    const tablesOnly = readSlice({ tablesOnly: true });
    expect(tablesOnly.content).toContain("**Table: Major Releases**");
    expect(tablesOnly.content).not.toContain("conceived in the late 1980s");

    const paged = readSlice({ sections: [0, 1], maxChars: 500, offset: 0 });
    expect(paged.returnedChars).toBeLessThanOrEqual(500);
    expect(paged.hasMore).toBe(false);
  });
});
