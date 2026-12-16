import { normalizeLang, type ClientConfig } from "./config.js";
import { WikimediaHttpClient, WikimediaHttpError } from "./http.js";

const WIKIDATA_QID_REGEX = /^Q\d+$/i;

const PRIORITY_PROPERTIES = [
  "P31", // instance of
  "P279", // subclass of
  "P17", // country
  "P36", // capital
  "P131", // located in administrative territorial entity
  "P571", // inception / founded
  "P576", // dissolved
  "P569", // date of birth
  "P570", // date of death
  "P112", // founded by
  "P170", // creator
  "P178", // developer
  "P169", // chief executive officer
  "P159", // headquarters location
  "P1082", // population
  "P2046", // area
  "P625", // coordinate location
  "P856", // official website
  "P275", // copyright license
  "P277", // programmed in
  "P348", // software version identifier
  "P39", // position held
  "P106", // occupation
  "P19", // place of birth
  "P20", // place of death
  "P452", // industry
  "P127", // owned by
];

const PRIORITY_INDEX = new Map(PRIORITY_PROPERTIES.map((p, i) => [p, i]));

export interface WikidataFact {
  propertyId: string;
  propertyLabel: string;
  values: string[];
}

export interface WikidataEntityFacts {
  id: string;
  redirectedFrom?: string;
  lang: string;
  label: string;
  description?: string;
  aliases: string[];
  url: string;
  facts: WikidataFact[];
  externalIds: Array<{ propertyId: string; propertyLabel: string; value: string }>;
}

interface WikidataSnak {
  snaktype: "value" | "somevalue" | "novalue";
  property: string;
  datatype?: string;
  datavalue?: {
    type: string;
    value: unknown;
  };
}

interface WikidataStatement {
  mainsnak: WikidataSnak;
  rank: "preferred" | "normal" | "deprecated";
  qualifiers?: Record<string, WikidataSnak[]>;
}

interface WikidataEntity {
  id: string;
  missing?: boolean;
  labels?: Record<string, { language: string; value: string }>;
  descriptions?: Record<string, { language: string; value: string }>;
  aliases?: Record<string, Array<{ language: string; value: string }>>;
  claims?: Record<string, WikidataStatement[]>;
}

interface WikidataApiResponse {
  entities?: Record<string, WikidataEntity>;
}

export function validateWikidataId(id: string): string {
  const trimmed = id.trim().toUpperCase();
  if (!WIKIDATA_QID_REGEX.test(trimmed)) {
    throw new Error(`Invalid Wikidata entity ID "${id}". Expected format like "Q42" or "Q28865".`);
  }
  return trimmed;
}

function formatOrdinal(n: number): string {
  const abs = Math.abs(n);
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${abs}th`;
  switch (abs % 10) {
    case 1:
      return `${abs}st`;
    case 2:
      return `${abs}nd`;
    case 3:
      return `${abs}rd`;
    default:
      return `${abs}th`;
  }
}

export function formatWikidataTime(raw: { time?: string; precision?: number }): string | undefined {
  if (!raw.time) {
    return undefined;
  }
  // Format: +1991-02-20T00:00:00Z or -0044-03-15T00:00:00Z
  const match = raw.time.match(/^([+-])(\d+)-(\d{2})-(\d{2})T/);
  if (!match) {
    return raw.time;
  }
  const sign = match[1];
  const year = Number(match[2]);
  const month = match[3];
  const day = match[4];
  const era = sign === "-" ? " BCE" : "";
  const precision = raw.precision ?? 11;

  if (precision <= 6) {
    const millennium = Math.max(1, Math.ceil(year / 1000));
    return `${formatOrdinal(millennium)} millennium${era}`;
  }
  if (precision === 7) {
    const century = Math.max(1, Math.ceil(year / 100));
    return `${formatOrdinal(century)} century${era}`;
  }
  if (precision === 8) {
    const decade = Math.floor(year / 10) * 10;
    return `${decade}s${era}`;
  }
  if (precision === 9) {
    return `${year}${era}`;
  }
  if (precision === 10) {
    return `${year}-${month}${era}`;
  }
  return `${year}-${month}-${day}${era}`;
}

/**
 * Formats a Wikidata quantity `amount` string without losing decimal precision
 * or rounding integers beyond Number.MAX_SAFE_INTEGER.
 */
export function formatWikidataAmount(amount: string): string {
  const cleaned = amount.trim().replace(/^\+/, "");
  const match = cleaned.match(/^(-?)(\d+)(\.\d+)?$/);
  if (!match) {
    return cleaned;
  }
  const sign = match[1] ?? "";
  const intPart = match[2] ?? "";
  const fracPart = match[3] ?? "";
  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${groupedInt}${fracPart}`;
}

function extractUnitQid(unitUrl?: string): string | undefined {
  if (!unitUrl || unitUrl === "1") {
    return undefined;
  }
  const match = unitUrl.match(/\/entity\/(Q\d+)$/);
  return match?.[1];
}

function buildLanguageFallbackParam(lang: string): string {
  return Array.from(new Set([lang, "mul", "en"])).join("|");
}

function pickLocalizedValue(
  map: Record<string, { value: string }> | undefined,
  lang: string
): string | undefined {
  if (!map) return undefined;
  return (
    map[lang]?.value ??
    map["mul"]?.value ??
    map["en"]?.value ??
    Object.values(map)[0]?.value
  );
}

function extractTemporalQualifiers(qualifiers?: Record<string, WikidataSnak[]>): string | undefined {
  if (!qualifiers) return undefined;

  const getFirstTime = (propId: string): string | undefined => {
    const snak = qualifiers[propId]?.[0];
    if (snak?.snaktype === "value" && snak.datavalue?.type === "time") {
      return formatWikidataTime(snak.datavalue.value as { time?: string; precision?: number });
    }
    return undefined;
  };

  const pointInTime = getFirstTime("P585");
  const startTime = getFirstTime("P580");
  const endTime = getFirstTime("P582");

  if (startTime && endTime) {
    return `${startTime}–${endTime}`;
  }
  if (startTime) {
    return `${startTime}–present`;
  }
  if (endTime) {
    return `until ${endTime}`;
  }
  if (pointInTime) {
    return pointInTime;
  }
  return undefined;
}

export class WikidataClient {
  constructor(
    private readonly http: WikimediaHttpClient,
    private readonly config: ClientConfig
  ) {}

  private apiUrl(params: Record<string, string>): string {
    const searchParams = new URLSearchParams({
      format: "json",
      formatversion: "2",
      ...params,
    });
    return `https://www.wikidata.org/w/api.php?${searchParams.toString()}`;
  }

  private async resolveLabels(ids: string[], lang: string): Promise<Map<string, string>> {
    const labels = new Map<string, string>();
    const unique = Array.from(new Set(ids));
    const languages = buildLanguageFallbackParam(lang);

    // Wikidata wbgetentities accepts up to 50 IDs per request
    for (let i = 0; i < unique.length; i += 50) {
      const chunk = unique.slice(i, i + 50);
      const url = this.apiUrl({
        action: "wbgetentities",
        ids: chunk.join("|"),
        props: "labels",
        languages,
      });
      const data = await this.http.getJson<WikidataApiResponse>(url, {
        ttlMs: 30 * 60_000,
      });
      for (const [requestedId, entity] of Object.entries(data.entities ?? {})) {
        const label = pickLocalizedValue(entity.labels, lang);
        if (label) {
          labels.set(requestedId, label);
          if (entity.id && entity.id !== requestedId) {
            labels.set(entity.id, label);
          }
        }
      }
    }
    return labels;
  }

  async getEntityFacts(
    rawQid: string,
    options: { lang?: string | undefined; maxFacts?: number | undefined } = {}
  ): Promise<WikidataEntityFacts> {
    const requestedQid = validateWikidataId(rawQid);
    const lang = normalizeLang(options.lang, this.config.defaultLang);
    const maxFacts = Math.min(Math.max(options.maxFacts ?? 25, 1), 60);
    const languages = buildLanguageFallbackParam(lang);

    const url = this.apiUrl({
      action: "wbgetentities",
      ids: requestedQid,
      props: "labels|descriptions|aliases|claims",
      languages,
    });

    const data = await this.http.getJson<WikidataApiResponse>(url);
    const entity = data.entities?.[requestedQid] ?? Object.values(data.entities ?? {})[0];
    if (!entity || entity.missing) {
      throw new WikimediaHttpError(`Wikidata entity "${requestedQid}" was not found.`, 404, url);
    }

    const canonicalId = entity.id || requestedQid;
    const claims = entity.claims ?? {};
    const propertyEntries = Object.entries(claims)
      .map(([propId, statements]) => {
        const nonDeprecated = statements.filter((s) => s.rank !== "deprecated");
        const preferred = nonDeprecated.filter((s) => s.rank === "preferred");
        const active = preferred.length > 0 ? preferred : nonDeprecated;
        return { propId, statements: active };
      })
      .filter((entry) => entry.statements.length > 0);

    const regularEntries: typeof propertyEntries = [];
    const externalIdEntries: typeof propertyEntries = [];

    for (const entry of propertyEntries) {
      const firstDatatype = entry.statements[0]?.mainsnak.datatype;
      if (firstDatatype === "external-id") {
        externalIdEntries.push(entry);
      } else if (firstDatatype !== "commonsMedia" && firstDatatype !== "geo-shape") {
        regularEntries.push(entry);
      }
    }

    regularEntries.sort((a, b) => {
      const aRank = PRIORITY_INDEX.get(a.propId) ?? 9999;
      const bRank = PRIORITY_INDEX.get(b.propId) ?? 9999;
      if (aRank !== bRank) return aRank - bRank;
      return Number(a.propId.slice(1)) - Number(b.propId.slice(1));
    });

    const selectedRegular = regularEntries.slice(0, maxFacts);
    const selectedExternal = externalIdEntries.slice(0, 8);

    // Collect all property IDs and referenced entity QIDs for batched label resolution
    const idsToResolve: string[] = [];
    for (const entry of [...selectedRegular, ...selectedExternal]) {
      idsToResolve.push(entry.propId);
      for (const stmt of entry.statements.slice(0, 5)) {
        const dv = stmt.mainsnak.datavalue;
        if (!dv) continue;
        if (dv.type === "wikibase-entityid") {
          const val = dv.value as { id?: string };
          if (val.id) idsToResolve.push(val.id);
        } else if (dv.type === "quantity") {
          const val = dv.value as { unit?: string };
          const unitQid = extractUnitQid(val.unit);
          if (unitQid) idsToResolve.push(unitQid);
        }
      }
    }

    const labels = await this.resolveLabels(idsToResolve, lang);

    const formatSnak = (snak: WikidataSnak): string | undefined => {
      if (snak.snaktype !== "value" || !snak.datavalue) {
        return undefined;
      }
      const { type, value } = snak.datavalue;
      if (type === "wikibase-entityid") {
        const entityVal = value as { id?: string };
        if (!entityVal.id) return undefined;
        const resolved = labels.get(entityVal.id);
        return resolved ? `${resolved} (${entityVal.id})` : entityVal.id;
      }
      if (type === "time") {
        return formatWikidataTime(value as { time?: string; precision?: number });
      }
      if (type === "quantity") {
        const qVal = value as { amount?: string; unit?: string };
        if (!qVal.amount) return undefined;
        const formatted = formatWikidataAmount(qVal.amount);
        const unitQid = extractUnitQid(qVal.unit);
        const unitLabel = unitQid ? labels.get(unitQid) : undefined;
        return unitLabel ? `${formatted} ${unitLabel}` : formatted;
      }
      if (type === "globecoordinate") {
        const cVal = value as { latitude?: number; longitude?: number };
        if (typeof cVal.latitude === "number" && typeof cVal.longitude === "number") {
          return `${cVal.latitude.toFixed(5)}, ${cVal.longitude.toFixed(5)}`;
        }
        return undefined;
      }
      if (type === "monolingualtext") {
        const mVal = value as { text?: string; language?: string };
        return mVal.text ? `${mVal.text} (${mVal.language ?? ""})`.trim() : undefined;
      }
      if (type === "string") {
        return String(value);
      }
      return undefined;
    };

    const facts: WikidataFact[] = [];
    for (const entry of selectedRegular) {
      const vals = Array.from(
        new Set(
          entry.statements
            .slice(0, 5)
            .map((stmt) => {
              const base = formatSnak(stmt.mainsnak);
              if (!base) return undefined;
              const temporal = extractTemporalQualifiers(stmt.qualifiers);
              return temporal ? `${base} (${temporal})` : base;
            })
            .filter((v): v is string => Boolean(v))
        )
      );
      if (vals.length > 0) {
        facts.push({
          propertyId: entry.propId,
          propertyLabel: labels.get(entry.propId) ?? entry.propId,
          values: vals,
        });
      }
    }

    const externalIds: Array<{ propertyId: string; propertyLabel: string; value: string }> = [];
    for (const entry of selectedExternal) {
      const val = formatSnak(entry.statements[0]!.mainsnak);
      if (val) {
        externalIds.push({
          propertyId: entry.propId,
          propertyLabel: labels.get(entry.propId) ?? entry.propId,
          value: val,
        });
      }
    }

    const label = pickLocalizedValue(entity.labels, lang) ?? canonicalId;
    const description = pickLocalizedValue(entity.descriptions, lang);
    const aliases = (
      entity.aliases?.[lang] ??
      entity.aliases?.["mul"] ??
      entity.aliases?.["en"] ??
      []
    )
      .map((a) => a.value)
      .slice(0, 8);

    const result: WikidataEntityFacts = {
      id: canonicalId,
      lang,
      label,
      aliases,
      url: `https://www.wikidata.org/wiki/${canonicalId}`,
      facts,
      externalIds,
    };
    if (canonicalId !== requestedQid) {
      result.redirectedFrom = requestedQid;
    }
    if (description) {
      result.description = description;
    }
    return result;
  }
}
