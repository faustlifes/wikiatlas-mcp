import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseParsoidHtml } from "../src/parser/parsoid.js";

const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/parsoid-sample.html", import.meta.url));
const PARSOID_FIXTURE = readFileSync(FIXTURE_PATH, "utf8");

describe("parseParsoidHtml (realistic Parsoid fixture)", () => {
  it("extracts infobox with collapsed newlines and ignores nested tables", () => {
    const { structure } = parseParsoidHtml(PARSOID_FIXTURE);

    expect(structure.infobox["Stable release"]).toBe("3.15.3 / 8 December 2026");
    expect(structure.infobox["Creator"]).toBe("Guido van Rossum");
    // Nested table inside Awards cell must NOT leak as a separate infobox key or data table
    expect(structure.infobox["Medal"]).toBeUndefined();
    expect(structure.tables).toHaveLength(1);
    expect(structure.tables[0]?.caption).toBe("Major Releases");
  });

  it("includes nested h3/h4 subsections in the outline with accurate levels and parentIndex", () => {
    const { structure } = parseParsoidHtml(PARSOID_FIXTURE);

    expect(
      structure.outline.map((s) => ({
        index: s.index,
        level: s.level,
        heading: s.heading,
        parentIndex: s.parentIndex,
      }))
    ).toEqual([
      { index: 0, level: 1, heading: "Lead", parentIndex: undefined },
      { index: 1, level: 2, heading: "History", parentIndex: undefined },
      { index: 2, level: 3, heading: "Early development", parentIndex: 1 },
      { index: 3, level: 4, heading: "Milestones", parentIndex: 2 },
      { index: 4, level: 2, heading: "Design", parentIndex: undefined },
      { index: 5, level: 2, heading: "Notes", parentIndex: undefined },
      { index: 6, level: 2, heading: "Einzelnachweise", parentIndex: undefined },
    ]);

    expect(structure.outline[3]?.tableCount).toBe(1);
    expect(structure.outline[1]?.tableCount).toBe(0);
    expect(structure.trust.citationNeededCount).toBe(1);
    expect(structure.trust.banners[0]).toContain("additional citations");
  });

  it("resolves citations by exact href fragment ID across reference groups without shifting", () => {
    const { readSlice } = parseParsoidHtml(PARSOID_FIXTURE);

    const historySlice = readSlice({
      sections: [1],
      includeCitations: true,
      includeTables: true,
    });

    expect(historySlice.content).toContain("December 1989.[37]");
    expect(historySlice.content).toContain("explanatory note.[a]");
    expect(historySlice.content).toContain("cleaned up legacy syntax.[note 1]");
    expect(historySlice.content).toContain("| Version | Year |");

    const byId = new Map(historySlice.references.map((r) => [r.id, r]));
    expect(byId.get("cite_note-vpeople-39")?.label).toBe("37");
    expect(byId.get("cite_note-vpeople-39")?.doi).toBe("10.1000/python-history");
    expect(byId.get("cite_note-alpha-1")?.label).toBe("a");
    expect(byId.get("cite_note-note-1")?.label).toBe("note 1");
    // Unused reference and Lead-only reference must NOT appear
    expect(byId.has("cite_note-release-1")).toBe(false);
    expect(byId.has("cite_note-unused-99")).toBe(false);
  });

  it("reads an individual nested subsection by index and excludes non-English reference sections by default", () => {
    const { readSlice } = parseParsoidHtml(PARSOID_FIXTURE);

    const subSlice = readSlice({ sections: [2] });
    expect(subSlice.content).toContain("### Early development");
    expect(subSlice.content).toContain("#### Milestones");
    expect(subSlice.content).not.toContain("## History");

    const defaultBody = readSlice({});
    expect(defaultBody.sectionsIncluded.map((s) => s.heading)).not.toContain("Einzelnachweise");
    expect(defaultBody.sectionsIncluded.map((s) => s.heading)).not.toContain("Notes");
  });

  it("paginates long content cleanly with hasMore and nextOffset", () => {
    const { readSlice } = parseParsoidHtml(PARSOID_FIXTURE);

    const page1 = readSlice({ maxChars: 500, offset: 0 });
    expect(page1.hasMore).toBe(true);
    expect(page1.nextOffset).toBe(500);
    expect(page1.returnedChars).toBe(500);

    const page2 = readSlice({ maxChars: 500, offset: page1.nextOffset });
    const full = readSlice({ maxChars: 50_000, offset: 0 });
    expect(page1.content + page2.content).toBe(full.content.slice(0, page1.returnedChars + page2.returnedChars));
  });
});
