import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock yahoo-finance2 default export with a class whose `chart` method we control.
const chartMock = vi.fn();
vi.mock('yahoo-finance2', () => ({
  default: class {
    chart = chartMock;
    constructor() {
      /* noop */
    }
  },
}));

// Import AFTER mock so the module under test picks up the mocked class.
const { yfinance } = await import('../../src/data/sources/yfinance.js');

function makeQuotes(
  timestamps: number[],
  opens: (number | null)[],
  highs: (number | null)[],
  lows: (number | null)[],
  closes: (number | null)[],
  volumes: (number | null)[],
) {
  return timestamps.map((ts, i) => ({
    date: new Date(ts * 1000),
    open: opens[i],
    high: highs[i],
    low: lows[i],
    close: closes[i],
    volume: volumes[i],
  }));
}

describe('yfinance source (yahoo-finance2)', () => {
  beforeEach(() => {
    chartMock.mockReset();
  });

  afterEach(() => {
    chartMock.mockReset();
  });

  it('parses yahoo-finance2 array response into Candle[]', async () => {
    chartMock.mockResolvedValueOnce({
      quotes: makeQuotes(
        [1000, 2000, 3000],
        [100, 101, 102],
        [101, 102, 103],
        [99, 100, 101],
        [100.5, 101.5, 102.5],
        [10000, 11000, 12000],
      ),
    });

    const candles = await yfinance.fetchCandles({
      source: 'yfinance',
      symbol: 'AAPL',
      timeframe: '1h',
      lookback: 10,
    });

    expect(candles.length).toBe(3);
    expect(candles[0]).toEqual({
      timestamp: 1000,
      open: 100,
      high: 101,
      low: 99,
      close: 100.5,
      volume: 10000,
    });
    expect(candles[2].close).toBe(102.5);
  });

  it('respects lookback by slicing the last N candles', async () => {
    const n = 10;
    chartMock.mockResolvedValueOnce({
      quotes: makeQuotes(
        Array.from({ length: n }, (_, i) => 1000 + i * 60),
        Array.from({ length: n }, (_, i) => 100 + i),
        Array.from({ length: n }, (_, i) => 101 + i),
        Array.from({ length: n }, (_, i) => 99 + i),
        Array.from({ length: n }, (_, i) => 100.5 + i),
        Array.from({ length: n }, () => 10000),
      ),
    });

    const candles = await yfinance.fetchCandles({
      source: 'yfinance',
      symbol: 'AAPL',
      timeframe: '1h',
      lookback: 3,
    });
    expect(candles.length).toBe(3);
    expect(candles[0].timestamp).toBe(1000 + 7 * 60);
  });

  it('translates 429-ish errors to a clear actionable message', async () => {
    chartMock.mockRejectedValueOnce(new Error('Yahoo returned 429 Too Many Requests'));
    await expect(
      yfinance.fetchCandles({ source: 'yfinance', symbol: 'AAPL', timeframe: '1h' }),
    ).rejects.toThrow(/rate-limited/i);
  });

  it('treats messages mentioning "rate" as rate-limited', async () => {
    chartMock.mockRejectedValueOnce(new Error('Service unavailable — please reduce your rate'));
    await expect(
      yfinance.fetchCandles({ source: 'yfinance', symbol: 'AAPL', timeframe: '1h' }),
    ).rejects.toThrow(/rate-limited/i);
  });

  it('propagates unrelated errors verbatim', async () => {
    chartMock.mockRejectedValueOnce(new Error('No quote data found for symbol BADSYM'));
    await expect(
      yfinance.fetchCandles({ source: 'yfinance', symbol: 'BADSYM', timeframe: '1h' }),
    ).rejects.toThrow(/No quote data found/);
  });

  it('skips quotes with null OHLC', async () => {
    chartMock.mockResolvedValueOnce({
      quotes: makeQuotes(
        [1000, 2000, 3000],
        [100, null, 102],
        [101, null, 103],
        [99, null, 101],
        [100.5, null, 102.5],
        [10000, null, 12000],
      ),
    });

    const candles = await yfinance.fetchCandles({
      source: 'yfinance',
      symbol: 'AAPL',
      timeframe: '1h',
    });
    expect(candles.length).toBe(2);
    expect(candles.every((c) => c.timestamp !== 2000)).toBe(true);
  });

  it('aggregates 1h candles into 2h buckets when timeframe=2h', async () => {
    chartMock.mockResolvedValueOnce({
      quotes: makeQuotes(
        [1000, 4600, 8200, 11800],
        [100, 101, 102, 103],
        [101, 102, 103, 104],
        [99, 100, 101, 102],
        [100.5, 101.5, 102.5, 103.5],
        [10000, 11000, 12000, 13000],
      ),
    });

    const candles = await yfinance.fetchCandles({
      source: 'yfinance',
      symbol: 'AAPL',
      timeframe: '2h',
    });
    expect(candles.length).toBe(2);
    expect(candles[0].open).toBe(100);
    expect(candles[0].close).toBe(101.5);
    expect(candles[0].volume).toBe(21000);
    expect(candles[0].high).toBe(102);
    expect(candles[0].low).toBe(99);
  });

  it('calls yf.chart with period1/period2 Date and the mapped interval', async () => {
    chartMock.mockResolvedValueOnce({
      quotes: makeQuotes([1000], [100], [101], [99], [100.5], [10000]),
    });

    await yfinance.fetchCandles({
      source: 'yfinance',
      symbol: 'AAPL',
      timeframe: '1d',
      lookback: 100,
    });

    expect(chartMock).toHaveBeenCalledWith(
      'AAPL',
      expect.objectContaining({
        interval: '1d',
        period1: expect.any(Date),
        period2: expect.any(Date),
        return: 'array',
      }),
    );
  });

  it('uses 1h interval for synthetic 4h timeframe (aggregation handled in-source)', async () => {
    chartMock.mockResolvedValueOnce({
      quotes: makeQuotes(
        [0, 3600, 7200, 10800, 14400, 18000, 21600, 25200],
        [100, 100, 100, 100, 100, 100, 100, 100],
        [101, 101, 101, 101, 101, 101, 101, 101],
        [99, 99, 99, 99, 99, 99, 99, 99],
        [100.5, 100.5, 100.5, 100.5, 100.5, 100.5, 100.5, 100.5],
        [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000],
      ),
    });

    await yfinance.fetchCandles({
      source: 'yfinance',
      symbol: 'AAPL',
      timeframe: '4h',
    });

    expect(chartMock).toHaveBeenCalledWith(
      'AAPL',
      expect.objectContaining({ interval: '1h' }),
    );
  });
});

// The suite above replaces the library, so it cannot notice a breaking release.
// These cases run the installed yahoo-finance2 and stub only the network.
describe('yfinance source against the installed yahoo-finance2', () => {
  async function loadRealSource(status: number, body: unknown) {
    vi.resetModules();
    vi.doUnmock('yahoo-finance2');
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    vi.stubGlobal('fetch', async () => new Response(text, { status }));
    return (await import('../../src/data/sources/yfinance.js')).yfinance;
  }

  const request = { source: 'yfinance', symbol: 'AAPL', timeframe: '1d', lookback: 10 } as const;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps candle shape, order and second-based timestamps, and tolerates new Yahoo fields', async () => {
    const period = { timezone: 'EST', start: 1700145000, end: 1700168400, gmtoffset: -18000 };
    const source = await loadRealSource(200, {
      chart: {
        error: null,
        result: [{
          meta: {
            currency: 'USD', symbol: 'AAPL', exchangeName: 'NMS', instrumentType: 'EQUITY',
            firstTradeDate: 345479400, regularMarketTime: 1700168400, gmtoffset: -18000,
            timezone: 'EST', exchangeTimezoneName: 'America/New_York', regularMarketPrice: 103,
            chartPreviousClose: 99, priceHint: 2, dataGranularity: '1d', range: '', validRanges: ['1d'],
            currentTradingPeriod: { pre: period, regular: period, post: period },
            fieldYahooAddsLater: 'ignored',
          },
          timestamp: [1699972200, 1700058600, 1700145000],
          indicators: {
            quote: [{
              open: [100, null, 102], high: [101, null, 104], low: [99, null, 101],
              close: [100.5, null, 103], volume: [10000, null, 12000],
            }],
          },
        }],
      },
    });

    expect(await source.fetchCandles(request)).toEqual([
      { timestamp: 1699972200, open: 100, high: 101, low: 99, close: 100.5, volume: 10000 },
      { timestamp: 1700145000, open: 102, high: 104, low: 101, close: 103, volume: 12000 },
    ]);
  });

  it.each([
    [404, 'Not Found', 'No data found, symbol may be delisted', /^No data found, symbol may be delisted$/],
    [429, 'Too Many Requests', 'Rate limited', /^Yahoo Finance rate-limited the request/],
  ])('keeps the message for a Yahoo %i error', async (status, code, description, expected) => {
    const source = await loadRealSource(status, { chart: { result: null, error: { code, description } } });
    await expect(source.fetchCandles(request)).rejects.toThrow(expected);
  });

  const yahooError = (code: string, description: string) => ({ chart: { result: null, error: { code, description } } });

  it.each([
    ['plain text', 'Too Many Requests\r\n'],
    ['JSON', yahooError('Too Many Requests', 'Too Many Requests')],
  ])('reports a 429 with a %s body as a rate limit', async (_kind, body) => {
    const source = await loadRealSource(429, body);
    await expect(source.fetchCandles(request)).rejects.toThrow(/^Yahoo Finance rate-limited the request/);
  });

  it.each([
    [500, 'Failed to generate a response'],
    [500, 'Request 429 failed, reduce your rate'],
    [400, yahooError('Bad Request', "Data doesn't exist for startDate = 1642900000, endDate = 1642986400")],
    [404, yahooError('Not Found', 'No data found for Corporate Bond')],
  ])('does not report a %i error as a rate limit because of its text', async (status, body) => {
    const source = await loadRealSource(status, body);
    const text = typeof body === 'string' ? body : body.chart.error.description;
    await expect(source.fetchCandles(request)).rejects.toThrow(text);
  });
});
