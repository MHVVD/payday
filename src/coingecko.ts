/**
 * Coingecko API client. Every number it returns carries the endpoint and time it came from,
 * so the agent can cite its sources and never invent a figure.
 */
export interface Sourced<T> {
  value: T;
  source: string; // e.g. "GET /onchain/networks/solana/tokens/multi/..."
  fetchedAt: string; // ISO time
}

export interface TokenMarket {
  mainnetMint: string;
  symbol: string;
  priceUsd: Sourced<number>;
  volume24hUsd: Sourced<number> | null;
  topPool: { address: string; name: string; reserveUsd: Sourced<number> } | null;
}

export interface Candle {
  t: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Trade {
  at: number; // unix seconds
  kind: "buy" | "sell";
  wallet: string;
  volumeUsd: number;
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export class Coingecko {
  private base: string;
  private header: string;

  constructor(
    private apiKey: string,
    plan: "pro" | "demo",
    private fetcher: Fetcher = fetch,
  ) {
    this.base = plan === "pro" ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
    this.header = plan === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
  }

  private async get(path: string): Promise<{ json: any; source: string; fetchedAt: string }> {
    const res = await this.fetcher(this.base + path, {
      headers: { accept: "application/json", [this.header]: this.apiKey },
    });
    if (!res.ok) throw new Error(`Coingecko ${res.status} on ${path}: ${(await res.text()).slice(0, 200)}`);
    return { json: await res.json(), source: `GET ${path.split("?")[0]}`, fetchedAt: new Date().toISOString() };
  }

  /** Prices, 24h volume and top-pool liquidity for up to 30 Solana tokens in one call. */
  async tokensMarket(mints: string[]): Promise<Map<string, TokenMarket>> {
    const out = new Map<string, TokenMarket>();
    if (mints.length === 0) return out;
    const path = `/onchain/networks/solana/tokens/multi/${mints.join(",")}?include=top_pools`;
    const { json, source, fetchedAt } = await this.get(path);
    const pools = new Map<string, any>();
    for (const inc of json.included ?? []) if (inc.type === "pool") pools.set(inc.id, inc);
    for (const t of json.data ?? []) {
      const a = t.attributes ?? {};
      const topId: string | undefined = t.relationships?.top_pools?.data?.[0]?.id;
      const pool = topId ? pools.get(topId) : undefined;
      const s = <T>(value: T): Sourced<T> => ({ value, source, fetchedAt });
      out.set(a.address, {
        mainnetMint: a.address,
        symbol: a.symbol,
        priceUsd: s(Number(a.price_usd)),
        volume24hUsd: a.volume_usd?.h24 != null ? s(Number(a.volume_usd.h24)) : null,
        topPool: pool
          ? {
              address: pool.attributes.address ?? String(topId).replace(/^solana_/, ""),
              name: pool.attributes.name,
              reserveUsd: s(Number(pool.attributes.reserve_in_usd)),
            }
          : null,
      });
    }
    return out;
  }

  /** OHLCV candles for a pool, newest last. timeframe: day | hour | minute. */
  async poolCandles(
    poolAddress: string,
    timeframe: "day" | "hour" | "minute",
    opts: { aggregate?: number; beforeTimestamp?: number; limit?: number; token?: string } = {},
  ): Promise<Sourced<Candle[]>> {
    const q = new URLSearchParams({ currency: "usd", limit: String(opts.limit ?? 200) });
    if (opts.aggregate) q.set("aggregate", String(opts.aggregate));
    if (opts.beforeTimestamp) q.set("before_timestamp", String(opts.beforeTimestamp));
    // Price the candles in the token we pay with, whichever side of the pool it is on.
    if (opts.token) q.set("token", opts.token);
    const path = `/onchain/networks/solana/pools/${poolAddress}/ohlcv/${timeframe}?${q}`;
    const { json, source, fetchedAt } = await this.get(path);
    const list: number[][] = json.data?.attributes?.ohlcv_list ?? [];
    const candles = list
      .map(([t, open, high, low, close, volume]) => ({ t, open, high, low, close, volume }))
      .sort((a, b) => a.t - b.t);
    return { value: candles, source, fetchedAt };
  }

  /** Pool trades from the last day (up to 300), newest first as Coingecko returns them. */
  async poolTrades(poolAddress: string, token?: string): Promise<Sourced<Trade[]>> {
    // With `token`, "buy" and "sell" are from the point of view of the token we pay with.
    const path = `/onchain/networks/solana/pools/${poolAddress}/trades${token ? `?token=${token}` : ""}`;
    const { json, source, fetchedAt } = await this.get(path);
    const trades: Trade[] = (json.data ?? []).map((d: any) => ({
      at: Math.floor(Date.parse(d.attributes.block_timestamp) / 1000),
      kind: d.attributes.kind === "sell" ? "sell" : "buy",
      wallet: String(d.attributes.tx_from_address ?? ""),
      volumeUsd: Number(d.attributes.volume_in_usd ?? 0),
    }));
    return { value: trades, source, fetchedAt };
  }

  /** How many units of a local currency one US dollar buys, using USDC's price in that currency. */
  async usdTo(currency: string): Promise<Sourced<number>> {
    const c = currency.toLowerCase();
    const path = `/simple/price?ids=usd-coin&vs_currencies=usd,${c}`;
    const { json, source, fetchedAt } = await this.get(path);
    const usd = Number(json["usd-coin"]?.usd);
    const local = Number(json["usd-coin"]?.[c]);
    if (!usd || !local) throw new Error(`No ${currency.toUpperCase()} rate from Coingecko`);
    return { value: local / usd, source, fetchedAt };
  }
}

export const ATTRIBUTION = "Data by Coingecko API";
