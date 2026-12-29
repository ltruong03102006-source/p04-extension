import { z } from 'zod';
import { createStructuredError } from '@/core/errors';
import {
  CAFEF_SOURCE_ID,
  stripHtmlTags,
} from './cafef-config';

export const CAFEF_PRICE_API_URL =
  'https://cafef.vn/du-lieu/Ajax/PageNew/PriceRealTimeHeader.ashx';
export const CAFEF_RATIOS_API_URL =
  'https://cafef.vn/du-lieu/Ajax/PageNew/ChiSoTaiChinh.ashx';

export const CAFEF_PRICE_POLLING_INTERVAL_MS = 60_000;
export const CAFEF_RATIOS_POLLING_INTERVAL_MS = 3_600_000;

const cafefPriceEnvelopeSchema = z
  .object({
    Success: z.boolean(),
    Message: z.string().nullable().optional(),
    Data: z
      .object({
        MaSan: z.number().int().nullable().optional(),
        Gia: z.number().finite().nullable().optional(),
        GiaThamChieu: z.number().finite().nullable().optional(),
        ThoiGian: z.string().nullable().optional(),
        KhoiLuong: z.number().finite().nonnegative().nullable().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const cafefRatioItemSchema = z
  .object({
    Text: z.string().nullable().optional(),
    Code: z.string().min(1),
    Value: z.string().nullable().optional(),
    Number: z.number().int().optional(),
  })
  .passthrough();

const cafefRatiosEnvelopeSchema = z
  .object({
    Success: z.boolean(),
    Message: z.string().nullable().optional(),
    Data: z.array(z.unknown()),
  })
  .passthrough();

export interface ParsedCafefPrice {
  readonly symbol: string;
  readonly rawExchangeCode: number | null;
  readonly price: number | null;
  readonly referencePrice: number | null;
  readonly priceChange: number | null;
  readonly priceChangePercent: number | null;
  readonly volume: number | null;
  readonly marketTimestamp: string | null;
  readonly currency: 'VND';
  readonly priceUnit: 'thousand_vnd';
}

export interface CafefRatioEntry {
  readonly code: string;
  readonly label: string | null;
  readonly rawValue: string | null;
  readonly numericValue: number | null;
  readonly unit: string | null;
}

export interface ParsedCafefRatios {
  readonly symbol: string;
  readonly periodLabel: string | null;
  readonly periodKey: string;
  readonly epsBasic: number | null;
  readonly epsDiluted: number | null;
  readonly pe: number | null;
  readonly pb: number | null;
  readonly bookValuePerShare: number | null;
  readonly marketCapBillionVnd: number | null;
  readonly avgVolume10d: number | null;
  readonly listedShares: number | null;
  readonly outstandingShares: number | null;
  readonly roe: number | null;
  readonly roa: number | null;
  readonly entries: readonly CafefRatioEntry[];
}

const MS_DATE_REGEX = /\/Date\((-?\d+)(?:[+-]\d{4})?\)\//;

export const parseMicrosoftJsonDate = (
  raw: string | null | undefined,
): string | null => {
  if (!raw) {
    return null;
  }
  const match = MS_DATE_REGEX.exec(raw.trim());
  if (!match?.[1]) {
    return null;
  }
  const ms = Number.parseInt(match[1], 10);
  if (!Number.isFinite(ms)) {
    return null;
  }
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

const roundTo4 = (value: number): number => Math.round(value * 10_000) / 10_000;

export const parseFormattedNumber = (
  raw: string | null | undefined,
): number | null => {
  if (!raw) {
    return null;
  }
  const cleaned = raw.replace(/,/g, '').trim();
  if (cleaned.length === 0 || cleaned === '-' || cleaned === 'N/A') {
    return null;
  }
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
};

const extractUnitFromLabel = (label: string | null): string | null => {
  if (!label) {
    return null;
  }
  const match = /\(([^)]+)\)/.exec(label);
  const unit = match?.[1]?.trim();
  return unit && unit.length > 0 ? unit : null;
};

const normalizePeriodKey = (periodLabel: string | null): string => {
  if (!periodLabel) {
    return 'latest';
  }
  const normalized = periodLabel
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized.length > 0 ? normalized : 'latest';
};

export const parseCafefPriceResponse = (
  payload: unknown,
  symbol: string,
): ParsedCafefPrice => {
  const normalizedSymbol = symbol.trim().toUpperCase();
  const parsed = cafefPriceEnvelopeSchema.safeParse(payload);
  if (!parsed.success || !parsed.data.Success) {
    throw createStructuredError({
      code: 'CAFEF_INVALID_PRICE_RESPONSE',
      category: 'INVALID_PAYLOAD',
      message: `CafeF price response for ${normalizedSymbol} does not match expected schema.`,
      sourceId: CAFEF_SOURCE_ID,
      retryable: false,
    });
  }

  const row = parsed.data.Data;
  const price = row.Gia ?? null;
  const referencePrice = row.GiaThamChieu ?? null;
  const hasDelta =
    price !== null && referencePrice !== null && Number.isFinite(price) && Number.isFinite(referencePrice);
  const priceChange = hasDelta ? roundTo4(price - referencePrice) : null;
  const priceChangePercent =
    hasDelta && referencePrice > 0
      ? roundTo4(((price - referencePrice) / referencePrice) * 100)
      : null;

  return {
    symbol: normalizedSymbol,
    rawExchangeCode: row.MaSan ?? null,
    price,
    referencePrice,
    priceChange,
    priceChangePercent,
    volume: row.KhoiLuong ?? null,
    marketTimestamp: parseMicrosoftJsonDate(row.ThoiGian),
    currency: 'VND',
    priceUnit: 'thousand_vnd',
  };
};

export const parseCafefRatiosResponse = (
  payload: unknown,
  symbol: string,
): ParsedCafefRatios => {
  const normalizedSymbol = symbol.trim().toUpperCase();
  const parsed = cafefRatiosEnvelopeSchema.safeParse(payload);
  if (!parsed.success || !parsed.data.Success) {
    throw createStructuredError({
      code: 'CAFEF_INVALID_RATIOS_RESPONSE',
      category: 'INVALID_PAYLOAD',
      message: `CafeF financial ratios response for ${normalizedSymbol} does not match expected schema.`,
      sourceId: CAFEF_SOURCE_ID,
      retryable: false,
    });
  }

  const entries: CafefRatioEntry[] = [];
  let periodLabel: string | null = null;
  let epsBasic: number | null = null;
  let epsDiluted: number | null = null;
  let pe: number | null = null;
  let pb: number | null = null;
  let bookValuePerShare: number | null = null;
  let marketCapBillionVnd: number | null = null;
  let avgVolume10d: number | null = null;
  let listedShares: number | null = null;
  let outstandingShares: number | null = null;

  for (const rawItem of parsed.data.Data) {
    const rowParsed = cafefRatioItemSchema.safeParse(rawItem);
    if (!rowParsed.success) {
      continue;
    }
    const row = rowParsed.data;
    const code = row.Code.trim();
    const label = row.Text ? stripHtmlTags(row.Text).trim() || null : null;
    const rawValue = row.Value?.trim() || null;
    const numericValue =
      code === 'ThoiGian' ? null : parseFormattedNumber(rawValue);
    const unit = extractUnitFromLabel(label);

    entries.push({
      code,
      label,
      rawValue,
      numericValue,
      unit,
    });

    if (code === 'ThoiGian') {
      periodLabel = rawValue;
    } else if (code === 'EPScoBan') {
      epsBasic = numericValue;
    } else if (code === 'EPSphaLoang') {
      epsDiluted = numericValue;
    } else if (code === 'P/E') {
      pe = numericValue;
    } else if (code === 'P/B' || (code === 'Beta' && label?.toUpperCase() === 'P/B')) {
      pb = numericValue;
    } else if (code === 'GiaTriSoSach') {
      bookValuePerShare = numericValue;
    } else if (code === 'VonHoaThiTruong') {
      marketCapBillionVnd = numericValue;
    } else if (code === 'KhopLenh10Phien') {
      avgVolume10d = numericValue;
    } else if (code === 'KlcpNY') {
      listedShares = numericValue;
    } else if (code === 'KlcpLuuHanh') {
      outstandingShares = numericValue;
    }
  }

  return {
    symbol: normalizedSymbol,
    periodLabel,
    periodKey: normalizePeriodKey(periodLabel),
    epsBasic,
    epsDiluted,
    pe,
    pb,
    bookValuePerShare,
    marketCapBillionVnd,
    avgVolume10d,
    listedShares,
    outstandingShares,
    roe: null,
    roa: null,
    entries,
  };
};
