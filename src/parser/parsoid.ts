import { parseHTML } from "linkedom";

export interface ParsedSectionOutline {
  index: number;
  level: number;
  heading: string;
  anchor: string;
  parentIndex?: number;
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
  id: string;
  label: string;
  footnoteNumber?: string;
  group?: string;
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
  references: Map<string, ParsedReference>;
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
  parentElement: DomElement | null;
  children: DomElement[];
  getAttribute(name: string): string | null;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): DomElement[];
  closest(selector: string): DomElement | null;
  cloneNode(deep?: boolean): DomElement;
  remove(): void;
};

const BOILERPLATE_HEADINGS = new Set([
  // English
  "references",
  "external links",
  "see also",
  "further reading",
  "notes",
  "bibliography",
  "sources",
  // German
  "einzelnachweise",
  "weblinks",
  "siehe auch",
  "literatur",
  // Russian
  "примечания",
  "ссылки",
  "см. также",
  "литература",
  // Ukrainian
  "примітки",
  "посилання",
  "див. також",
  "література",
  // French
  "références",
  "notes et références",
  "liens externes",
  "voir aussi",
  "bibliographie",
  // Spanish
  "referencias",
  "enlaces externos",
  "véase también",
  "bibliografía",
  // Japanese / Chinese
  "脚注",
  "外部リンク",
  "関連項目",
  "参考文献",
  "参考资料",
  "外部链接",
  "参见",
]);

function cleanWhitespace(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function cleanSingleLine(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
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
    selectors.push("sup.reference", "sup.mw-ref", ".mw-ref");
  }
  for (const el of root.querySelectorAll(selectors.join(","))) {
    el.remove();
  }
}

function extractCellText(cell: DomElement, singleLine = true): string {
  const clone = cell.cloneNode(true);
  for (const el of clone.querySelectorAll("style, script, sup.reference, sup.mw-ref, .mw-ref")) {
    el.remove();
  }
  for (const br of clone.querySelectorAll("br")) {
    br.textContent = ", ";
  }
  const raw = clone.textContent ?? "";
  const cleaned = singleLine ? cleanSingleLine(raw) : cleanWhitespace(raw);
  return cleaned.replace(/\s*,\s*,+/g, ", ").replace(/^,\s*|,\s*$/g, "");
}

function extractInfobox(doc: DomElement): Record<string, string> {
  const infobox = doc.querySelector("table.infobox");
  if (!infobox) {
    return {};
  }
  const result: Record<string, string> = {};
  const rows = infobox.querySelectorAll("tr");
  for (const row of rows) {
    // Only process direct rows of the infobox table, never rows inside nested tables
    if (row.closest("table") !== infobox) {
      continue;
    }
    const th = row.children.find((c) => c.tagName.toUpperCase() === "TH");
    const td = row.children.find((c) => c.tagName.toUpperCase() === "TD");
    if (!th || !td) {
      continue;
    }
    const key = extractCellText(th, true);
    const value = extractCellText(td, true);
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
    const text = cleanSingleLine(clone.textContent ?? "");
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

function decodeFragmentId(href: string): string | undefined {
  const hashIdx = href.indexOf("#");
  if (hashIdx === -1) {
    return undefined;
  }
  const fragment = href.slice(hashIdx + 1).trim();
  if (!fragment) {
    return undefined;
  }
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

function buildReferenceLabel(footnoteNumber?: string, group?: string, fallback?: string): string {
  if (footnoteNumber) {
    if (group && group !== "lower-alpha" && group !== "upper-alpha") {
      return `${group} ${footnoteNumber}`;
    }
    return footnoteNumber;
  }
  if (fallback) {
    return fallback.replace(/^\[|\]$/g, "").trim();
  }
  return "?";
}

function extractReferences(doc: DomElement): Map<string, ParsedReference> {
  const map = new Map<string, ParsedReference>();
  const lists = doc.querySelectorAll("ol.references");
  const seenIds = new Set<string>();

  const processItem = (li: DomElement, positionInList: number, listGroup?: string) => {
    const id = li.id?.trim();
    if (!id || seenIds.has(id)) {
      return;
    }
    seenIds.add(id);

    const clone = li.cloneNode(true);
    for (const backlink of clone.querySelectorAll(".mw-cite-backlink, style, script")) {
      backlink.remove();
    }
    const text = cleanSingleLine(clone.textContent ?? "");
    if (!text) {
      return;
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

    const footnoteNumber =
      li.getAttribute("data-mw-footnote-number")?.trim() || String(positionInList);
    const group =
      li.getAttribute("data-mw-group")?.trim() || listGroup || undefined;
    const label = buildReferenceLabel(footnoteNumber, group);

    const ref: ParsedReference = {
      id,
      label,
      footnoteNumber,
      text: text.slice(0, 400),
    };
    if (group) {
      ref.group = group;
    }
    if (url) {
      ref.url = url;
    }
    if (doi) {
      ref.doi = doi;
    }
    map.set(id, ref);
  };

  for (const ol of lists) {
    const listGroup = ol.getAttribute("data-mw-group")?.trim() || undefined;
    let pos = 0;
    for (const child of ol.children) {
      if (child.tagName.toUpperCase() === "LI") {
        pos += 1;
        processItem(child, pos, listGroup);
      }
    }
  }

  // Fallback for any standalone li[id^="cite_note"] outside ol.references
  let extraPos = 0;
  for (const li of doc.querySelectorAll("li[id^='cite_note']")) {
    extraPos += 1;
    processItem(li, extraPos);
  }

  return map;
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n+/g, " ").trim();
}

function tableToMarkdown(headers: string[], rows: string[][], caption?: string): string {
  const colCount = Math.max(headers.length, ...rows.map((r) => r.length), 0);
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
  // Never treat nested tables (inside infoboxes, navboxes, or other tables) as standalone data tables
  if (table.parentElement?.closest("table") !== null) {
    return false;
  }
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
  const directRows = table.querySelectorAll("tr").filter((r) => r.closest("table") === table);
  return directRows.length >= 2;
}

function parseDataTable(
  table: DomElement,
  tableIndex: number,
  sectionIndex: number,
  sectionHeading: string
): ParsedTable | undefined {
  const captionEl = table.children.find((c) => c.tagName.toUpperCase() === "CAPTION");
  const caption = captionEl ? extractCellText(captionEl, true) : undefined;
  const directRows = table.querySelectorAll("tr").filter((r) => r.closest("table") === table);
  let headers: string[] = [];
  const rows: string[][] = [];

  for (const tr of directRows) {
    const cells = tr.children.filter(
      (c) => c.tagName.toUpperCase() === "TH" || c.tagName.toUpperCase() === "TD"
    );
    if (cells.length === 0) {
      continue;
    }
    const allTh = cells.every((c) => c.tagName.toUpperCase() === "TH");
    const values = cells.map((c) => extractCellText(c, true));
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

/**
 * Clones a section element and removes nested `<section data-mw-section-id>` subtrees
 * so each section renders only its own direct content cleanly.
 */
function cloneDirectSectionContent(sectionEl: DomElement): DomElement {
  const clone = sectionEl.cloneNode(true);
  for (const nested of clone.querySelectorAll("section[data-mw-section-id]")) {
    nested.remove();
  }
  return clone;
}

function renderDirectSectionMarkdown(
  sectionEl: DomElement,
  options: {
    includeCitations: boolean;
    includeTables: boolean;
    tablesForSection: ParsedTable[];
    referencesById: Map<string, ParsedReference>;
  }
): { markdown: string; citedRefs: Array<{ label: string; id: string }> } {
  const clone = cloneDirectSectionContent(sectionEl);
  stripNoiseNodes(clone, options.includeCitations);

  // Remove reference lists and tables from prose pass (tables are optionally re-inserted cleanly)
  for (const el of clone.querySelectorAll("ol.references, .reflist, .mw-references-wrap, table")) {
    el.remove();
  }

  const citedRefs: Array<{ label: string; id: string }> = [];
  if (options.includeCitations) {
    for (const sup of clone.querySelectorAll("sup.mw-ref, sup.reference")) {
      const link = sup.querySelector("a[href]");
      const href = link?.getAttribute("href") ?? "";
      const refId = decodeFragmentId(href);
      const matchedRef = refId ? options.referencesById.get(refId) : undefined;

      if (matchedRef) {
        const inlineGroup = sup.getAttribute("data-mw-group")?.trim() || matchedRef.group;
        const inlineLabel = buildReferenceLabel(
          matchedRef.footnoteNumber,
          inlineGroup,
          sup.textContent ?? undefined
        );
        citedRefs.push({ label: inlineLabel, id: matchedRef.id });
        sup.textContent = `[${inlineLabel}]`;
      } else {
        const rawText = cleanSingleLine(sup.textContent ?? "");
        if (/^\[.+\]$/.test(rawText)) {
          sup.textContent = rawText;
        } else {
          sup.remove();
        }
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
      const text = cleanSingleLine(node.textContent ?? "");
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
    citedRefs,
  };
}

function getAllSections(body: DomElement): DomElement[] {
  const all = body.querySelectorAll("section[data-mw-section-id]");
  if (all.length > 0) {
    return all;
  }
  return [body];
}

function findDirectHeading(secEl: DomElement): DomElement | null {
  for (const h of secEl.querySelectorAll("h2, h3, h4, h5, h6")) {
    if (h.closest("section[data-mw-section-id]") === secEl) {
      return h;
    }
  }
  return null;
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
  const sectionEls = getAllSections(body);

  const outline: ParsedSectionOutline[] = [];
  const tables: ParsedTable[] = [];
  const tablesBySection = new Map<number, ParsedTable[]>();
  const sectionElByIndex = new Map<number, DomElement>();
  const childrenByParent = new Map<number, number[]>();
  const isStructuralReferenceSection = new Set<number>();

  let globalTableIdx = 0;

  // First pass: map element -> numeric section index
  const indexByEl = new Map<DomElement, number>();
  sectionEls.forEach((secEl, fallbackIdx) => {
    const attrId = secEl.getAttribute("data-mw-section-id");
    const index = attrId !== null && !Number.isNaN(Number(attrId)) ? Number(attrId) : fallbackIdx;
    indexByEl.set(secEl, index);
    sectionElByIndex.set(index, secEl);
  });

  sectionEls.forEach((secEl) => {
    const index = indexByEl.get(secEl) as number;
    const parentSecEl = secEl.parentElement?.closest("section[data-mw-section-id]") ?? null;
    const parentIndex = parentSecEl ? indexByEl.get(parentSecEl) : undefined;
    if (parentIndex !== undefined) {
      const list = childrenByParent.get(parentIndex) ?? [];
      list.push(index);
      childrenByParent.set(parentIndex, list);
    }

    const headingEl = findDirectHeading(secEl);
    const heading =
      index === 0
        ? "Lead"
        : cleanSingleLine(headingEl?.textContent ?? `Section ${index}`);
    const level =
      index === 0
        ? 1
        : headingEl
          ? Number(headingEl.tagName.slice(1))
          : 2;
    const anchor = headingEl?.id || heading.toLowerCase().replace(/\s+/g, "_");

    // Language-agnostic detection of reference sections
    const directClone = cloneDirectSectionContent(secEl);
    if (directClone.querySelector("ol.references, .reflist, .mw-references-wrap") !== null) {
      isStructuralReferenceSection.add(index);
    }

    const sectionTables: ParsedTable[] = [];
    for (const tableEl of secEl.querySelectorAll("table")) {
      if (tableEl.closest("section[data-mw-section-id]") !== secEl) {
        continue;
      }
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

    const preview = renderDirectSectionMarkdown(secEl, {
      includeCitations: false,
      includeTables: false,
      tablesForSection: [],
      referencesById: references,
    });
    const charCount = preview.markdown.length;
    const paragraphCount = directClone.querySelectorAll("p").length;

    const outlineItem: ParsedSectionOutline = {
      index,
      level,
      heading,
      anchor,
      charCount,
      estimatedTokens: Math.ceil(charCount / 4),
      paragraphCount,
      tableCount: sectionTables.length,
    };
    if (parentIndex !== undefined) {
      outlineItem.parentIndex = parentIndex;
    }
    outline.push(outlineItem);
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

  const collectWithDescendants = (rootIdx: number, target: Set<number>): void => {
    target.add(rootIdx);
    for (const childIdx of childrenByParent.get(rootIdx) ?? []) {
      collectWithDescendants(childIdx, target);
    }
  };

  const outlineOrder = new Map<number, number>();
  outline.forEach((item, pos) => outlineOrder.set(item.index, pos));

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
            collectWithDescendants(found.index, matched);
          }
        } else {
          const needle = String(selector).trim().toLowerCase();
          for (const item of outline) {
            if (
              item.heading.toLowerCase() === needle ||
              item.anchor.toLowerCase() === needle ||
              item.heading.toLowerCase().includes(needle)
            ) {
              collectWithDescendants(item.index, matched);
            }
          }
        }
      }
      selectedIndices = Array.from(matched).sort(
        (a, b) => (outlineOrder.get(a) ?? 0) - (outlineOrder.get(b) ?? 0)
      );
    } else {
      // Exclude reference sections (language-agnostic) and multilingual boilerplate sections + their descendants
      const excluded = new Set<number>();
      for (const item of outline) {
        if (
          isStructuralReferenceSection.has(item.index) ||
          BOILERPLATE_HEADINGS.has(item.heading.toLowerCase())
        ) {
          collectWithDescendants(item.index, excluded);
        }
      }
      selectedIndices = outline.filter((s) => !excluded.has(s.index)).map((s) => s.index);
    }

    const parts: string[] = [];
    const sectionsIncluded: Array<{ index: number; heading: string }> = [];
    const includedTables: ParsedTable[] = [];
    const labelToRefIds = new Map<string, string[]>();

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
          parts.push(`## ${meta.heading}\n\n${secTables.map((t) => t.markdown).join("\n\n")}`);
        }
        continue;
      }

      const rendered = renderDirectSectionMarkdown(secEl, {
        includeCitations,
        includeTables,
        tablesForSection: secTables,
        referencesById: references,
      });

      if (rendered.markdown) {
        sectionsIncluded.push({ index: idx, heading: meta.heading });
        if (includeTables) {
          includedTables.push(...secTables);
        }
        for (const cited of rendered.citedRefs) {
          const list = labelToRefIds.get(cited.label) ?? [];
          if (!list.includes(cited.id)) {
            list.push(cited.id);
          }
          labelToRefIds.set(cited.label, list);
        }
        parts.push(rendered.markdown);
      }
    }

    const fullText = parts.join("\n\n");
    const sliced = fullText.slice(offset, offset + maxChars);
    const hasMore = offset + sliced.length < fullText.length;

    // Only include references whose exact [label] marker appears in the returned slice
    const resolvedReferences: ParsedReference[] = [];
    if (includeCitations && !tablesOnly) {
      const seenRefIds = new Set<string>();
      const markerRegex = /\[([^\]]+)\]/g;
      let match: RegExpExecArray | null;
      while ((match = markerRegex.exec(sliced)) !== null) {
        const label = match[1];
        if (!label) continue;
        const ids = labelToRefIds.get(label);
        if (!ids) continue;
        for (const id of ids) {
          if (seenRefIds.has(id)) continue;
          const ref = references.get(id);
          if (ref) {
            seenRefIds.add(id);
            resolvedReferences.push(ref);
          }
        }
      }
    }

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
