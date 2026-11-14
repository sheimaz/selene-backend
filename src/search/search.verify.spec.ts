import {
  buildResponse,
  isEvidenced,
  normalizeUrl,
  storeMatches,
} from './search.verify.js';

const output = {
  interpreted: {
    category: 'shoes',
    color: 'white',
    size: '40',
    maxBudgetTnd: 250,
  },
  results: [
    {
      name: 'Real sneaker',
      store: 'Shop A',
      category: 'shoes' as const,
      price: 199,
      currency: 'tnd',
      productUrl: 'https://www.shop-a.tn/p/sneaker/?utm=x',
      sizesListed: [] as string[],
      note: null,
    },
    {
      name: 'Invented sneaker',
      store: 'Shop B',
      category: 'shoes' as const,
      price: 150,
      currency: 'TND',
      productUrl: 'https://shop-b.tn/p/fake',
      sizesListed: [] as string[],
      note: null,
    },
    {
      name: 'No price',
      store: 'Shop C',
      category: 'shoes' as const,
      price: null,
      currency: null,
      productUrl: 'https://shop-c.tn/item',
      sizesListed: [] as string[],
      note: 'sizes not listed',
    },
    {
      name: 'Bad link',
      store: 'Shop D',
      category: 'shoes' as const,
      price: 10,
      currency: 'TND',
      productUrl: 'javascript:alert(1)',
      sizesListed: [] as string[],
      note: null,
    },
  ],
};

describe('search verification', () => {
  const searched = {
    urls: new Set(
      ['https://shop-a.tn/p/sneaker', 'http://shop-c.tn/item/'].map(
        normalizeUrl,
      ),
    ),
    pages: [],
  };

  it('keeps only links that came back from the web search', () => {
    const res = buildResponse('white sneakers', output, searched);
    expect(res.results.map((r) => r.name)).toEqual([
      'Real sneaker',
      'No price',
    ]);
    expect(res.droppedUnverified).toBe(2);
  });

  it('never fills in a missing price and normalises currency', () => {
    const res = buildResponse('white sneakers', output, searched);
    expect(res.results[0].price).toEqual({ amount: 199, currency: 'TND' });
    expect(res.results[1].price).toBeNull();
  });

  it('matches URLs ignoring protocol, www, query and trailing slash', () => {
    expect(normalizeUrl('https://www.Shop.tn/a/b/?x=1#y')).toBe(
      normalizeUrl('http://shop.tn/a/b'),
    );
  });

  it('drops results above the budget in dinars, keeps unknown prices', () => {
    const withBudget = {
      interpreted: { ...output.interpreted, maxBudgetTnd: 150 },
      results: [
        {
          name: 'Cheap',
          store: 'A',
          category: 'outerwear' as const,
          price: 79,
          currency: 'DT',
          productUrl: 'https://shop-a.tn/p/sneaker',
          sizesListed: [] as string[],
          note: null,
        },
        {
          name: 'Too expensive',
          store: 'C',
          category: 'outerwear' as const,
          price: 599.9,
          currency: 'TND',
          productUrl: 'https://shop-c.tn/item',
          sizesListed: [] as string[],
          note: null,
        },
      ],
    };
    const res = buildResponse('jacket', withBudget, searched);
    expect(res.results.map((r) => r.name)).toEqual(['Cheap']);
    expect(res.results[0].price).toEqual({ amount: 79, currency: 'TND' });
  });

  it('keeps only chosen stores and product types', () => {
    const res = buildResponse('sneakers', output, searched, {
      stores: ['shop c'],
      categories: ['shoes'],
      sizes: [],
    });
    expect(res.results.map((r) => r.name)).toEqual(['No price']);
    const none = buildResponse('sneakers', output, searched, {
      stores: [],
      categories: ['bags'],
      sizes: [],
    });
    expect(none.results).toEqual([]);
  });

  it('matches store names loosely', () => {
    expect(storeMatches('Zara Tunisie', 'Zara')).toBe(true);
    expect(storeMatches('Pull & Bear', 'Pull&Bear')).toBe(true);
    expect(storeMatches('Kiabi Tunisie', 'Zara')).toBe(false);
  });

  it('trusts product links listed on a page the model opened (same site only)', () => {
    const evidence = {
      urls: new Set([normalizeUrl('https://kiabi.tn/collections/robes')]),
      pages: [
        {
          host: 'kiabi.tn',
          text: '[Robe fleurie](https://kiabi.tn/products/robe-fleurie) 79 DT\n[Robe noire](/products/robe-noire) 99 DT',
        },
      ],
    };
    expect(
      isEvidenced('https://www.kiabi.tn/products/robe-fleurie', evidence),
    ).toBe(true);
    expect(
      isEvidenced('https://kiabi.tn/products/robe-noire?variant=1', evidence),
    ).toBe(true);
    expect(
      isEvidenced('https://kiabi.tn/products/robe-inventee', evidence),
    ).toBe(false);
    expect(
      isEvidenced('https://other-shop.tn/products/robe-fleurie', evidence),
    ).toBe(false);
    expect(isEvidenced('https://kiabi.tn/', evidence)).toBe(false);
  });

  it('returns each link only once', () => {
    const dup = {
      ...output,
      results: [
        output.results[0],
        { ...output.results[0], name: 'Same page again' },
      ],
    };
    const res = buildResponse('sneakers', dup, searched);
    expect(res.results.map((r) => r.name)).toEqual(['Real sneaker']);
  });
});
