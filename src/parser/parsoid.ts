import { parseHTML } from "linkedom";

export interface ParsedSectionOutline {
  index: number;
  level: number;
  heading: string;
  anchor: string;
  charCount: number;
  estimatedTokens: number;
  paragraphCount: number;
  tableCount: number;
}

export interface ParsedTable {
  index: number;
  sectionIndex: number;
  sectionHeading: string;
  caption?: string;
  headers: string[];
  rows: string[][];
  markdown: string;
}

export interface ParsedReference {
  number: number;
  id: string;
  text: string;
  url?: string;
  doi?: string;
}

export interface TrustSignals {
  banners: string[];
  citationNeededCount: number;
}

export interface ParsedArticleStructure {
  infobox: Record<string, string>;
  outline: ParsedSectionOutline[];
  tables: ParsedTable[];
  references: Map<number, ParsedReference>;
  trust: TrustSignals;
  totalChars: number;
  estimatedTotalTokens: number;
}

export interface ReadSliceResult {
  content: string;
  sectionsIncluded: Array<{ index: number; heading: string }>;
  tables: ParsedTable[];
  references: ParsedReference[];
  totalChars: number;
  returnedChars: number;
  offset: number;
  nextOffset?: number;
  hasMore: boolean;
}

type DomElement = {
  tagName: string;
  id: string;
  className: string;
  textContent: string | null;
  children: DomElement[];
  childNodes: Array<{ nodeType: number; textContent: string | null } & Partial<DomElement>>;
  getAttribute(name: string): string | null;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): DomElement[];
  closest?(selector: string): DomElement | null;
  cloneNode(deep?: boolean): DomElement;
  remove(): void;
};

function cleanWhitespace(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripNoiseNodes(root: DomElement, keepCitations: boolean): void {
  const selectors = [
    "style",
    "script",
    "link",
    ".mw-editsection",
    ".mw-empty-elt",
    ".noprint",
    ".sistersitebox",
    ".navbox",
    ".vertical-navbox",
    ".metadata",
    ".hatnote",
    ".shortdescription",
    "table.infobox",
    "table.ambox",
    "table.ombox",
    "table.tmbox",
  ];
  if (!keepCitations) {
    selectors.push("sup.reference", ".mw-ref");
  }
  for (const el of root.querySelectorAll(selectors.join(","))) {
    el.remove();
  }
}

function extractInlineCitationNumber(text: string): number | undefined {
  const match = text.match(/\[(\d+)\]/);
  if (!match?.[1]) {
    return undefined;
  }
  return Number(match[1]);
}

function extractCellText(cell: DomElement): string {
  const clone = cell.cloneNode(true);
  for (const el of clone.querySelectorAll("style, script, sup.reference, .mw-ref")) {
    el.remove();
  }
  // Replace <br> with ", " for readability inside tables/infoboxes
  for (const br of clone.querySelectorAll("br")) {
    br.textContent = ", ";
  }
  return cleanWhitespace(clone.textContent ?? "").replace(/\s*,\s*,+/g, ", ");
}

function extractInfobox(doc: DomElement): Record<string, string> {
  const infobox = doc.querySelector("table.infobox");
  if (!infobox) {
    return {};
  }
  const result: Record<string, string> = {};
  const rows = infobox.querySelectorAll("tr");
  for (const row of rows) {
    const th = row.querySelector("th");
    const td = row.querySelector("td");
    if (!th || !td) {
      continue;
    }
    const key = extractCellText(th);
    const value = extractCellText(td);
    if (key && value && key.length <= 80 && Object.keys(result).length < 40) {
      result[key] = value.slice(0, 400);
    }
  }
  return result;
}

function extractTrustSignals(doc: DomElement): TrustSignals {
  const banners: string[] = [];
  const seen = new Set<string>();

  for (const box of doc.querySelectorAll(".ambox, .mbox-text")) {
    const clone = box.cloneNode(true);
    for (const el of clone.querySelectorAll("style, script, .hide-when-compact")) {
      el.remove();
    }
    const text = cleanWhitespace(clone.textContent ?? "");
    if (text && text.length >= 15) {
      const compact = text.slice(0, 220);
      const key = compact.slice(0, 60).toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        banners.push(compact);
      }
    }
    if (banners.length >= 6) {
      break;
    }
  }

  let citationNeededCount = 0;
  for (const sup of doc.querySelectorAll("sup")) {
    const text = (sup.textContent ?? "").toLowerCase();
    if (text.includes("citation needed") || text.includes("verification needed")) {
      citationNeededCount += 1;
    }
  }

  return { banners, citationNeededCount };
}

function extractReferences(doc: DomElement): Map<number, ParsedReference> {
  const map = new Map<number, ParsedReference>();
  const items = doc.querySelectorAll("ol.references > li, li[id^='cite_note']");
  let counter = 0;

  for (const li of items) {
    counter += 1;
    const id = li.id || `cite_note-${counter}`;
    const clone = li.cloneNode(true);
    for (const backlink of clone.querySelectorAll(".mw-cite-backlink, style, script")) {
      backlink.remove();
    }
    const text = cleanWhitespace(clone.textContent ?? "");
    if (!text) {
      continue;
    }

    let url: string | undefined;
    let doi: string | undefined;
    for (const link of li.querySelectorAll("a[href]")) {
      const href = link.getAttribute("href") ?? "";
      if (!doi && href.includes("doi.org/")) {
        doi = href.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
      }
      if (
        !url &&
        /^https?:\/\//i.test(href) &&
        !href.includes("wikipedia.org") &&
        !href.includes("archive.org")
      ) {
        url = href;
      }
    }
    if (!url) {
      const fallbackLink = li.querySelector("a[href^='http']");
      const href = fallbackLink?.getAttribute("href") ?? undefined;
      if (href && !href.includes("wikipedia.org")) {
        url = href;
      }
    }

    const ref: ParsedReference = {
      number: counter,
      id,
      text: text.slice(0, 400),
    };
    if (url) {
      ref.url = url;
    }
    if (doi) {
      ref.doi = doi;
    }
    map.set(counter, ref);
  }

  return map;
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n+/g, " ").trim();
}

function tableToMarkdown(headers: string[], rows: string[][], caption?: string): string {
  const colCount = Math.max(
    headers.length,
    ...rows.map((r) => r.length),
    0
  );
  if (colCount === 0) {
    return "";
  }

  const normalizedHeaders =
    headers.length > 0
      ? Array.from({ length: colCount }, (_, i) => escapeMarkdownCell(headers[i] ?? ""))
      : Array.from({ length: colCount }, (_, i) => `Col ${i + 1}`);

  const lines: string[] = [];
  if (caption) {
    lines.push(`**Table: ${caption}**`);
  }
  lines.push(`| ${normalizedHeaders.join(" | ")} |`);
  lines.push(`| ${normalizedHeaders.map(() => "---").join(" | ")} |`);
  for (const row of rows.slice(0, 50)) {
    const padded = Array.from({ length: colCount }, (_, i) => escapeMarkdownCell(row[i] ?? ""));
    lines.push(`| ${padded.join(" | ")} |`);
  }
  if (rows.length > 50) {
    lines.push(`_(truncated: showing 50 of ${rows.length} rows)_`);
  }
  return lines.join("\n");
}

function isDataTable(table: DomElement): boolean {
  const cls = (table.className || "").toLowerCase();
  if (
    cls.includes("infobox") ||
    cls.includes("navbox") ||
    cls.includes("ambox") ||
    cls.includes("ombox") ||
    cls.includes("tmbox") ||
    cls.includes("mbox") ||
    cls.includes("metadata") ||
    cls.includes("sidebar")
  ) {
    return false;
  }
  const rows = table.querySelectorAll("tr");
  return rows.length >= 2;
}

function parseDataTable(
  table: DomElement,
  tableIndex: number,
  sectionIndex: number,
  sectionHeading: string
): ParsedTable | undefined {
  const captionEl = table.querySelector("caption");
  const caption = captionEl ? extractCellText(captionEl) : undefined;
  const allRows = table.querySelectorAll("tr");
  let headers: string[] = [];
  const rows: string[][] = [];

  for (const tr of allRows) {
    const cells = tr.children.filter(
      (c) => c.tagName.toUpperCase() === "TH" || c.tagName.toUpperCase() === "TD"
    );
    if (cells.length === 0) {
      continue;
    }
    const allTh = cells.every((c) => c.tagName.toUpperCase() === "TH");
    const values = cells.map((c) => extractCellText(c));
    if (allTh && headers.length === 0) {
      headers = values;
    } else if (values.some(Boolean)) {
      rows.push(values);
    }
  }

  if (rows.length === 0) {
    return undefined;
  }

  const parsed: ParsedTable = {
    index: tableIndex,
    sectionIndex,
    sectionHeading,
    headers,
    rows,
    markdown: tableToMarkdown(headers, rows, caption),
  };
  if (caption) {
    parsed.caption = caption;
  }
  return parsed;
}

function renderSectionMarkdown(
  sectionEl: DomElement,
  options: {
    includeCitations: boolean;
    includeTables: boolean;
    tablesForSection: ParsedTable[];
  }
): { markdown: string; citedNumbers: number[] } {
  const clone = sectionEl.cloneNode(true);
  stripNoiseNodes(clone, options.includeCitations);

  // Remove reference lists and tables from prose pass (tables are optionally re-inserted cleanly)
  for (const el of clone.querySelectorAll("ol.references, .reflist, table")) {
    el.remove();
  }

  const citedNumbers = new Set<number>();
  if (options.includeCitations) {
    for (const sup of clone.querySelectorAll("sup.reference, sup.mw-ref")) {
      const num = extractInlineCitationNumber(sup.textContent ?? "");
      if (num !== undefined) {
        citedNumbers.add(num);
        sup.textContent = `[${num}]`;
      } else {
        sup.remove();
      }
    }
  }

  const blocks: string[] = [];
  const blockNodes = clone.querySelectorAll("h2, h3, h4, h5, h6, p, ul, ol, blockquote, dl");
  const processed = new Set<DomElement>();

  for (const node of blockNodes) {
    if (processed.has(node)) {
      continue;
    }
    const tag = node.tagName.toUpperCase();
    if (tag === "H2" || tag === "H3" || tag === "H4" || tag === "H5" || tag === "H6") {
      const level = Number(tag.slice(1));
      const text = cleanWhitespace(node.textContent ?? "");
      if (text) {
        blocks.push(`${"#".repeat(level)} ${text}`);
      }
    } else if (tag === "P") {
      const text = cleanWhitespace(node.textContent ?? "");
      if (text) {
        blocks.push(text);
      }
    } else if (tag === "UL" || tag === "OL") {
      const items = node.children.filter((c) => c.tagName.toUpperCase() === "LI");
      const lines: string[] = [];
      items.forEach((li, idx) => {
        processed.add(li);
        for (const nested of li.querySelectorAll("p, ul, ol")) {
          processed.add(nested);
        }
        const text = cleanWhitespace(li.textContent ?? "");
        if (text) {
          lines.push(tag === "OL" ? `${idx + 1}. ${text}` : `- ${text}`);
        }
      });
      if (lines.length > 0) {
        blocks.push(lines.join("\n"));
      }
    } else if (tag === "BLOCKQUOTE") {
      for (const nested of node.querySelectorAll("p")) {
        processed.add(nested);
      }
      const text = cleanWhitespace(node.textContent ?? "");
      if (text) {
        blocks.push(`> ${text}`);
      }
    } else if (tag === "DL") {
      const text = cleanWhitespace(node.textContent ?? "");
      if (text) {
        blocks.push(text);
      }
    }
  }

  if (options.includeTables && options.tablesForSection.length > 0) {
    for (const table of options.tablesForSection) {
      if (table.markdown) {
        blocks.push(table.markdown);
      }
    }
  }

  return {
    markdown: blocks.join("\n\n").trim(),
    citedNumbers: Array.from(citedNumbers).sort((a, b) => a - b),
  };
}

function getTopLevelSections(body: DomElement): DomElement[] {
  const direct = body.children.filter(
    (c) => c.tagName.toUpperCase() === "SECTION" && c.getAttribute("data-mw-section-id") !== null
  );
  if (direct.length > 0) {
    return direct;
  }
  const all = body.querySelectorAll("section[data-mw-section-id]");
  if (all.length > 0) {
    return all;
  }
  return [body];
}

export function parseParsoidHtml(html: string): {
  structure: ParsedArticleStructure;
  readSlice: (options?: {
    sections?: Array<string | number>;
    includeTables?: boolean;
    tablesOnly?: boolean;
    includeCitations?: boolean;
    maxChars?: number;
    offset?: number;
  }) => ReadSliceResult;
} {
  const { document } = parseHTML(html);
  const body = (document.body ?? document.documentElement) as unknown as DomElement;

  const infobox = extractInfobox(body);
  const trust = extractTrustSignals(body);
  const references = extractReferences(body);
  const sectionEls = getTopLevelSections(body);

  const outline: ParsedSectionOutline[] = [];
  const tables: ParsedTable[] = [];
  const tablesBySection = new Map<number, ParsedTable[]>();

  let globalTableIdx = 0;

  sectionEls.forEach((secEl, fallbackIdx) => {
    const attrId = secEl.getAttribute("data-mw-section-id");
    const index = attrId !== null && !Number.isNaN(Number(attrId)) ? Number(attrId) : fallbackIdx;
    const headingEl = secEl.querySelector("h2, h3, h4, h5, h6");
    const heading =
      index === 0
        ? "Lead"
        : cleanWhitespace(headingEl?.textContent ?? `Section ${index}`);
    const level =
      index === 0
        ? 1
        : headingEl
          ? Number(headingEl.tagName.slice(1))
          : 2;
    const anchor = headingEl?.id || heading.toLowerCase().replace(/\s+/g, "_");

    const sectionTables: ParsedTable[] = [];
    for (const tableEl of secEl.querySelectorAll("table")) {
      if (!isDataTable(tableEl)) {
        continue;
      }
      const parsed = parseDataTable(tableEl, globalTableIdx, index, heading);
      if (parsed) {
        tables.push(parsed);
        sectionTables.push(parsed);
        globalTableIdx += 1;
      }
    }
    tablesBySection.set(index, sectionTables);

    const preview = renderSectionMarkdown(secEl, {
      includeCitations: false,
      includeTables: false,
      tablesForSection: [],
    });
    const charCount = preview.markdown.length;
    const paragraphCount = secEl.querySelectorAll("p").length;

    outline.push({
      index,
      level,
      heading,
      anchor,
      charCount,
      estimatedTokens: Math.ceil(charCount / 4),
      paragraphCount,
      tableCount: sectionTables.length,
    });
  });

  const totalChars = outline.reduce((sum, s) => sum + s.charCount, 0);

  const structure: ParsedArticleStructure = {
    infobox,
    outline,
    tables,
    references,
    trust,
    totalChars,
    estimatedTotalTokens: Math.ceil(totalChars / 4),
  };

  const readSlice = (
    options: {
      sections?: Array<string | number>;
      includeTables?: boolean;
      tablesOnly?: boolean;
      includeCitations?: boolean;
      maxChars?: number;
      offset?: number;
    } = {}
  ): ReadSliceResult => {
    const includeTables = options.includeTables ?? true;
    const tablesOnly = options.tablesOnly ?? false;
    const includeCitations = options.includeCitations ?? true;
    const maxChars = Math.min(Math.max(options.maxChars ?? 12_000, 500), 60_000);
    const offset = Math.max(options.offset ?? 0, 0);

    let selectedIndices: number[];
    if (options.sections && options.sections.length > 0) {
      const matched = new Set<number>();
      for (const selector of options.sections) {
        if (typeof selector === "number" || /^\d+$/.test(String(selector).trim())) {
          const targetIdx = Number(selector);
          const found = outline.find((s) => s.index === targetIdx);
          if (found) {
            matched.add(found.index);
          }
        } else {
          const needle = String(selector).trim().toLowerCase();
          for (const item of outline) {
            if (
              item.heading.toLowerCase() === needle ||
              item.anchor.toLowerCase() === needle ||
              item.heading.toLowerCase().includes(needle)
            ) {
              matched.add(item.index);
            }
          }
        }
      }
      selectedIndices = Array.from(matched).sort((a, b) => a - b);
    } else {
      // Exclude trailing boilerplate sections like "References", "External links", "See also", "Notes"
      const boilerplate = new Set([
        "references",
        "external links",
        "see also",
        "further reading",
        "notes",
        "bibliography",
      ]);
      selectedIndices = outline
        .filter((s) => !boilerplate.has(s.heading.toLowerCase()))
        .map((s) => s.index);
    }

    const sectionElByIndex = new Map<number, DomElement>();
    sectionEls.forEach((el, idx) => {
      const attrId = el.getAttribute("data-mw-section-id");
      const index = attrId !== null && !Number.isNaN(Number(attrId)) ? Number(attrId) : idx;
      sectionElByIndex.set(index, el);
    });

    const parts: string[] = [];
    const sectionsIncluded: Array<{ index: number; heading: string }> = [];
    const includedTables: ParsedTable[] = [];
    const citedSet = new Set<number>();

    for (const idx of selectedIndices) {
      const meta = outline.find((s) => s.index === idx);
      const secEl = sectionElByIndex.get(idx);
      if (!meta || !secEl) {
        continue;
      }
      const secTables = tablesBySection.get(idx) ?? [];

      if (tablesOnly) {
        if (secTables.length > 0) {
          sectionsIncluded.push({ index: idx, heading: meta.heading });
          includedTables.push(...secTables);
          parts.push(
            `## ${meta.heading}\n\n${secTables.map((t) => t.markdown).join("\n\n")}`
          );
        }
        continue;
      }

      const rendered = renderSectionMarkdown(secEl, {
        includeCitations,
        includeTables,
        tablesForSection: secTables,
      });

      if (rendered.markdown) {
        sectionsIncluded.push({ index: idx, heading: meta.heading });
        if (includeTables) {
          includedTables.push(...secTables);
        }
        for (const num of rendered.citedNumbers) {
          citedSet.add(num);
        }
        parts.push(rendered.markdown);
      }
    }

    const fullText = parts.join("\n\n");
    const sliced = fullText.slice(offset, offset + maxChars);
    const hasMore = offset + sliced.length < fullText.length;

    // Only include references actually cited in the returned slice
    const sliceCitedNumbers = new Set<number>();
    if (includeCitations && !tablesOnly) {
      const regex = /\[(\d+)\]/g;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(sliced)) !== null) {
        const num = Number(match[1]);
        if (citedSet.has(num) || references.has(num)) {
          sliceCitedNumbers.add(num);
        }
      }
    }

    const resolvedReferences: ParsedReference[] = Array.from(sliceCitedNumbers)
      .sort((a, b) => a - b)
      .map((num) => references.get(num))
      .filter((r): r is ParsedReference => r !== undefined);

    const result: ReadSliceResult = {
      content: sliced,
      sectionsIncluded,
      tables: includedTables,
      references: resolvedReferences,
      totalChars: fullText.length,
      returnedChars: sliced.length,
      offset,
      hasMore,
    };
    if (hasMore) {
      result.nextOffset = offset + sliced.length;
    }
    return result;
  };

  return { structure, readSlice };
}
