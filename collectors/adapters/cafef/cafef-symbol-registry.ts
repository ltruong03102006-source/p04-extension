import type {
  CafefExchange,
  CafefRelatedCompany,
} from './cafef-article-parser';

export interface TrackedCafefSymbol {
  readonly symbol: string;
  readonly exchange: CafefExchange | null;
  readonly companyName: string | null;
  readonly companyUrl: string | null;
  readonly lastSeenAt: string;
}

export interface CafefSymbolRegistryOptions {
  readonly maxSymbols?: number;
  readonly seedSymbols?: readonly string[];
}

const SYMBOL_REGEX = /^[A-Z][A-Z0-9]{1,5}$/;

export class CafefSymbolRegistry {
  private readonly maxSymbols: number;
  private readonly entries = new Map<string, TrackedCafefSymbol>();

  constructor(options: CafefSymbolRegistryOptions = {}) {
    this.maxSymbols = Math.max(1, options.maxSymbols ?? 10);
    if (options.seedSymbols) {
      const now = new Date(0).toISOString();
      for (const raw of options.seedSymbols) {
        this.registerSymbol(raw, null, now);
      }
    }
  }

  registerSymbol(
    rawSymbol: string,
    exchange: CafefExchange | null = null,
    seenAt: string = new Date().toISOString(),
  ): boolean {
    const symbol = rawSymbol.trim().toUpperCase();
    if (!SYMBOL_REGEX.test(symbol)) {
      return false;
    }
    const existing = this.entries.get(symbol);
    this.entries.delete(symbol);
    this.entries.set(symbol, {
      symbol,
      exchange: exchange ?? existing?.exchange ?? null,
      companyName: existing?.companyName ?? null,
      companyUrl: existing?.companyUrl ?? null,
      lastSeenAt: seenAt,
    });
    this.evictIfNeeded();
    return true;
  }

  registerCompanies(
    companies: readonly CafefRelatedCompany[],
    seenAt: string = new Date().toISOString(),
  ): void {
    for (const company of companies) {
      const symbol = company.symbol.trim().toUpperCase();
      if (!SYMBOL_REGEX.test(symbol)) {
        continue;
      }
      const existing = this.entries.get(symbol);
      this.entries.delete(symbol);
      this.entries.set(symbol, {
        symbol,
        exchange: company.exchange,
        companyName: company.companyName ?? existing?.companyName ?? null,
        companyUrl: company.companyUrl,
        lastSeenAt: seenAt,
      });
      this.evictIfNeeded();
    }
  }

  listSymbols(limit?: number): readonly TrackedCafefSymbol[] {
    const latestFirst = Array.from(this.entries.values()).reverse();
    const cap =
      limit !== undefined && limit >= 0
        ? Math.min(limit, this.maxSymbols)
        : this.maxSymbols;
    return latestFirst.slice(0, cap);
  }

  get(symbol: string): TrackedCafefSymbol | null {
    return this.entries.get(symbol.trim().toUpperCase()) ?? null;
  }

  size(): number {
    return this.entries.size;
  }

  private evictIfNeeded(): void {
    while (this.entries.size > this.maxSymbols) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.entries.delete(oldestKey);
    }
  }
}
