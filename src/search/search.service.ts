import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import {
  BadGatewayException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  ClaudeSearchOutput,
  NO_FILTERS,
  type SearchFilters,
  type SearchResponse,
} from './search.schema.js';
import {
  buildResponse,
  emptyEvidence,
  emptyResponse,
  hostOf,
  normalizeUrl,
} from './search.verify.js';

const SYSTEM_PROMPT = `You are a shopping search assistant for women in Tunisia.
Use web search to find real, currently listed women's fashion products (clothes, shoes, bags, accessories) that match the user's request.

How to search:
- For broad requests (e.g. "jacket"), cast a wide net: run several searches covering different Tunisian stores and styles, so the user gets plenty of options.
- If the user names a brand (e.g. Zara, Bershka, Pull&Bear, Stradivarius, Mango, Kiabi), search that brand's Tunisian website and Tunisian stores that sell it.
- When a search result is a category or collection page (e.g. "Robes femme"), open it with web_fetch and list the individual products on it, with their own product links and prices.
- Write searches in French as well as English when useful: many Tunisian stores list products in French (e.g. "veste femme", "baskets femme").

Rules:
- Prefer online stores that sell in Tunisia and show prices in Tunisian dinars (TND / DT). Include other stores only if few Tunisian results exist, and keep their own currency.
- Only include product URLs that appeared in your search results or in the pages you opened. Never construct or guess a URL. Prefer individual product pages over category pages.
- Copy the price exactly as shown. If no price is shown, set price and currency to null and still include the product. Never estimate or convert prices.
- Do not claim sizes or stock are available unless the page says so; mention it in "note" only if shown.
- Respect the budget and size in the request when the information is available.
- Set "sizesListed" to the sizes shown on the page or search result (e.g. ["S","M"] or ["38","39"]); use an empty list if none are shown. Never guess sizes.
- Set "category" to the closest of: tops, bottoms, dresses, outerwear (jackets, coats, blazers), shoes, bags, accessories, other.
- Return up to 15 results, best matches first. Return an empty list only if nothing suitable was found.`;

/** Server-side search loop limit: re-send on pause_turn at most this many times. */
const MAX_CONTINUATIONS = 3;

/** Identical searches within this window are answered from memory (instant, free). */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

function cacheKey(query: string, f: SearchFilters): string {
  const list = (v: string[]) =>
    [...v]
      .map((x) => x.toLowerCase())
      .sort()
      .join(',');
  return [
    query.toLowerCase().replace(/\s+/g, ' ').trim(),
    list(f.stores),
    list(f.categories),
    list(f.sizes),
  ].join('|');
}

/** Filters go in the user message so the system prompt stays identical (cacheable). */
function userMessage(query: string, f: SearchFilters): string {
  const lines = [query];
  if (f.stores.length)
    lines.push(`Only search these stores: ${f.stores.join(', ')}.`);
  if (f.categories.length)
    lines.push(`Only these product types: ${f.categories.join(', ')}.`);
  if (f.sizes.length)
    lines.push(
      `Wanted sizes: ${f.sizes.join(', ')} (prefer products listing one of these sizes, but do not exclude products whose sizes aren't shown).`,
    );
  return lines.join('\n');
}

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly configured: boolean;
  /** Identical searches already running share one request (no double cost). */
  private readonly inFlight = new Map<string, Promise<SearchResponse>>();
  private readonly cache = new Map<
    string,
    { at: number; value: SearchResponse }
  >();

  constructor(config: ConfigService) {
    // The SDK reads ANTHROPIC_API_KEY from the environment.
    this.configured = Boolean(config.get<string>('ANTHROPIC_API_KEY'));
    if (!this.configured) {
      this.logger.warn(
        'ANTHROPIC_API_KEY is not set: /search will be unavailable',
      );
    }
    this.client = new Anthropic();
    this.model = config.get<string>('CLAUDE_MODEL') ?? 'claude-opus-5-5';
  }

  async search(
    query: string,
    filters: SearchFilters = NO_FILTERS,
  ): Promise<SearchResponse> {
    if (!this.configured) {
      throw new ServiceUnavailableException(
        'Search is not configured: add ANTHROPIC_API_KEY to backend/.env',
      );
    }

    const key = cacheKey(query, filters);
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      this.logger.log(`"${query}": served from cache`);
      return hit.value;
    }

    const running = this.inFlight.get(key);
    if (running) {
      this.logger.log(`"${query}": joined a search already in progress`);
      return running;
    }
    const promise = this.runSearch(query, filters);
    this.inFlight.set(key, promise);
    let result: SearchResponse;
    try {
      result = await promise;
    } finally {
      this.inFlight.delete(key);
    }
    // Only remember useful answers; an empty result may just be bad luck.
    if (result.results.length > 0) {
      if (this.cache.size >= CACHE_MAX_ENTRIES) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(key, { at: Date.now(), value: result });
    }
    return result;
  }

  private async runSearch(
    query: string,
    filters: SearchFilters,
  ): Promise<SearchResponse> {
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      { role: 'user', content: userMessage(query, filters) },
    ];
    const evidence = emptyEvidence();

    try {
      for (let attempt = 0; attempt <= MAX_CONTINUATIONS; attempt++) {
        const response = await this.client.beta.messages.parse({
          model: this.model,
          max_tokens: 16000,
          system: SYSTEM_PROMPT,
          output_config: {
            effort: 'medium',
            format: betaZodOutputFormat(ClaudeSearchOutput),
          },
          tools: [
            { type: 'web_search_20260209', name: 'web_search', max_uses: 5 },
            // Lets the model open collection pages and list the products on them.
            {
              type: 'web_fetch_20260209',
              name: 'web_fetch',
              max_uses: 4,
              max_content_tokens: 15000,
            },
          ],
          // Re-route automatically if the main model declines a request.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          messages,
        });

        for (const block of response.content) {
          if (
            block.type === 'web_search_tool_result' &&
            Array.isArray(block.content)
          ) {
            for (const result of block.content)
              evidence.urls.add(normalizeUrl(result.url));
          }
          if (
            block.type === 'web_fetch_tool_result' &&
            block.content.type === 'web_fetch_result'
          ) {
            const page = block.content;
            evidence.urls.add(normalizeUrl(page.url));
            if (page.content.source.type === 'text') {
              evidence.pages.push({
                host: hostOf(page.url),
                text: page.content.source.data,
              });
            }
          }
        }

        if (response.stop_reason === 'pause_turn') {
          messages.push({ role: 'assistant', content: response.content });
          continue;
        }

        if (response.stop_reason === 'refusal') {
          this.logger.warn(
            `Search declined: ${response.stop_details?.category ?? 'unknown'}`,
          );
          return emptyResponse(query);
        }

        const output = response.parsed_output;
        if (!output)
          throw new BadGatewayException('Search returned an unreadable answer');

        const result = buildResponse(query, output, evidence, filters);
        this.logger.log(
          `"${query}": ${result.results.length} results, ${result.droppedUnverified} unverified dropped, ` +
            `${evidence.urls.size} pages seen, ${evidence.pages.length} opened, tokens in/out ${response.usage.input_tokens}/${response.usage.output_tokens}`,
        );
        return result;
      }
      throw new BadGatewayException(
        'Search took too long; try a more specific query',
      );
    } catch (error) {
      throw mapError(error, this.logger);
    }
  }
}

function mapError(error: unknown, logger: Logger): HttpException {
  if (error instanceof HttpException) return error;
  if (error instanceof Anthropic.AuthenticationError) {
    logger.error('Anthropic API key is missing or invalid');
    return new InternalServerErrorException('Search is not configured');
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new HttpException(
      'Too many searches right now, try again shortly',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
  if (error instanceof Anthropic.BadRequestError) {
    // Account-level problems (e.g. monthly spend limit reached) arrive as 400s.
    // This is a private app, so show the API's own explanation.
    logger.error(`Anthropic API error 400: ${error.message}`);
    return new BadGatewayException(
      `Search unavailable: ${apiErrorMessage(error) ?? 'request rejected'}`,
    );
  }
  if (error instanceof Anthropic.APIError) {
    logger.error(`Anthropic API error ${error.status}: ${error.message}`);
    return new BadGatewayException('Search service error');
  }
  logger.error(error instanceof Error ? error.message : String(error));
  return new InternalServerErrorException('Search failed');
}

/** The human-readable message inside an API error body, if present. */
function apiErrorMessage(
  error: InstanceType<typeof Anthropic.APIError>,
): string | null {
  const body: unknown = error.error;
  if (typeof body !== 'object' || body === null || !('error' in body))
    return null;
  const inner: unknown = body.error;
  if (typeof inner !== 'object' || inner === null || !('message' in inner))
    return null;
  return typeof inner.message === 'string' ? inner.message : null;
}
