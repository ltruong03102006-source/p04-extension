import type { HashService } from '@/core/identity';
import { createStructuredError } from '@/core/errors';

const toHex = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
};

export class WebCryptoHashService implements HashService {
  private readonly encoder = new TextEncoder();

  async sha256(value: string): Promise<string> {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
      throw new Error(
        createStructuredError({
          code: 'HASH_GENERATION_FAILED',
          category: 'INTERNAL_ERROR',
          message: 'Web Crypto API subtle.digest is unavailable.',
          retryable: false,
        }).message,
      );
    }
    const encoded = this.encoder.encode(value);
    const digest = await subtle.digest('SHA-256', encoded);
    return toHex(digest);
  }
}
