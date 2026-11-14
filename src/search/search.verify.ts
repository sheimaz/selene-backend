import {
  NO_FILTERS,
  type ClaudeSearchOutput,
  type SearchFilters,
  type SearchResponse,
  type SearchResult,
} from './search.schema.js';

/** What the model actually saw: search-result URLs and the text of pages it opened. */
export type LinkEvidence = {
  urls: Set<string>;
  pages: { host: string; text: string }[];
};

export function emptyEvidence(): LinkEvidence {
  return { urls: new Set(), pages: [] };
}

/**
 * A product link is trusted if it was a search result or opened page, or if it
 * appears in the text of a page the model opened on the same site (e.g. a
 * product listed on a collection page).
 */
export function isEvidenced(url: string, evidence: LinkEvidence): boolean {
  if (!isHttpUrl(url)) return false;
  const normalized = normalizeUrl(url);
  if (evidence.urls.has(normalized)) return true;
  const slash = normalized.indexOf('/');
  if (slash < 0) return false;
  const host = normalized.slice(0, slash);
  const path = normalized.slice(slash);
  if (path.length < 2) return false;
  return evidence.pages.some(
    (p) => p.host === host && p.text.toLowerCase().includes(path),
  );
}

export function buildResponse(
  query: string,
  output: ClaudeSearchOutput,
  evidence: LinkEvidence,
  filters: SearchFilters = NO_FILTERS,
): SearchResponse {
  const verified: SearchResult[] = [];
  const seenLinks = new Set<string>();
  let dropped = 0;

  for (const r of output.results) {
    // Guard against invented links: keep only URLs the model actually saw.
    if (!isEvidenced(r.productUrl, evidence)) {
      dropped++;
      continue;
    }
    // One result per link (the same category page can come back several times).
    // Query strings matter here (e.g. "?page=5"), so compare full URLs.
    const linkKey = r.productUrl.trim().toLowerCase().replace(/\/+$/, '');
    if (seenLinks.has(linkKey)) continue;
    seenLinks.add(linkKey);
    const price =
      r.price !== null && r.currency
        ? { amount: r.price, currency: normalizeCurrency(r.currency) }
        : null;
    // Enforce the budget in code: the model doesn't always respect it.
    const budget = output.interpreted.maxBudgetTnd;
    if (budget !== null && price?.currency === 'TND' && price.amount > budget) {
      continue;
    }
    // Enforce the chosen stores and types in code too.
    if (
      filters.categories.length > 0 &&
      !filters.categories.includes(r.category)
    ) {
      continue;
    }
    if (
      filters.stores.length > 0 &&
      !filters.stores.some((st) => storeMatches(r.store, st))
    ) {
      continue;
    }
    verified.push({
      name: r.name,
      store: r.store,
      category: r.category,
      price,
      url: r.productUrl,
      sizes: r.sizesListed,
      note: r.note,
    });
  }

  return {
    query,
    interpreted: output.interpreted,
    results: verified,
    droppedUnverified: dropped,
    searchedAt: new Date().toISOString(),
  };
}

export function emptyResponse(query: string): SearchResponse {
  return {
    query,
    interpreted: {
      category: null,
      color: null,
      size: null,
      maxBudgetTnd: null,
    },
    results: [],
    droppedUnverified: 0,
    searchedAt: new Date().toISOString(),
  };
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** Compare URLs by host + path, ignoring protocol, "www.", query, hash and trailing slash. */
export function hostOf(value: string): string {
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function normalizeUrl(value: string): string {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const path = url.pathname.replace(/\/+$/, '');
    return `${host}${path}`;
  } catch {
    return value;
  }
}

/** "DT", "dt", "TND", "dinar" all mean Tunisian dinars. */
function normalizeCurrency(value: string): string {
  const v = value.trim().toUpperCase();
  return v === 'DT' || v === 'TND' || v.startsWith('DINAR') ? 'TND' : v;
}

/** Loose store-name match: "Zara Tunisie" matches "Zara", "Pull & Bear" matches "Pull&Bear". */
export function storeMatches(resultStore: string, wanted: string): boolean {
  const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
  const a = norm(resultStore);
  const b = norm(wanted);
  return b.length > 0 && (a.includes(b) || b.includes(a));
}
