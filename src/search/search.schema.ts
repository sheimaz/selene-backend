import { z } from 'zod';

export const CATEGORIES = [
  'tops',
  'bottoms',
  'dresses',
  'outerwear',
  'shoes',
  'bags',
  'accessories',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

/** What Claude must return. Prices are copied as found, never estimated. */
export const ClaudeSearchOutput = z.object({
  interpreted: z.object({
    category: z.string().nullable(),
    color: z.string().nullable(),
    size: z.string().nullable(),
    maxBudgetTnd: z.number().nullable(),
  }),
  results: z.array(
    z.object({
      name: z.string(),
      store: z.string(),
      category: z.enum(CATEGORIES),
      /** Price exactly as shown on the page/search result; null if not shown. */
      price: z.number().nullable(),
      currency: z.string().nullable(),
      productUrl: z.string(),
      /** Sizes shown on the page/search result; empty if not shown. */
      sizesListed: z.array(z.string()),
      /** Short factual note, e.g. "sizes not listed" — never invented stock info. */
      note: z.string().nullable(),
    }),
  ),
});

export type ClaudeSearchOutput = z.infer<typeof ClaudeSearchOutput>;

export type SearchResult = {
  name: string;
  store: string;
  category: Category;
  price: { amount: number; currency: string } | null;
  url: string;
  /** Sizes the page lists; empty means unknown, not unavailable. */
  sizes: string[];
  note: string | null;
};

/** Optional filters chosen in the app before searching. */
export type SearchFilters = {
  stores: string[];
  categories: Category[];
  sizes: string[];
};

export const NO_FILTERS: SearchFilters = {
  stores: [],
  categories: [],
  sizes: [],
};

export type SearchResponse = {
  query: string;
  interpreted: ClaudeSearchOutput['interpreted'];
  results: SearchResult[];
  /** Results Claude returned whose link was not in the actual search results. */
  droppedUnverified: number;
  searchedAt: string;
};
