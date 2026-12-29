import { browser } from 'wxt/browser';
import type { TelegramTokenProvider } from '@/collectors/adapters/telegram';

const TELEGRAM_TOKEN_STORAGE_KEY = 'telegram.bot_token';

export class TelegramSessionTokenStore implements TelegramTokenProvider {
  private accessLevelConfigured = false;

  private async ensureTrustedContext(): Promise<void> {
    if (this.accessLevelConfigured) {
      return;
    }
    const session = browser.storage?.session;
    if (session && typeof session.setAccessLevel === 'function') {
      await session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    }
    this.accessLevelConfigured = true;
  }

  async getToken(): Promise<string | null> {
    await this.ensureTrustedContext();
    const raw = await browser.storage.session.get(TELEGRAM_TOKEN_STORAGE_KEY);
    const value: unknown = raw[TELEGRAM_TOKEN_STORAGE_KEY];
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  async setToken(token: string): Promise<void> {
    await this.ensureTrustedContext();
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      await this.clearToken();
      return;
    }
    await browser.storage.session.set({
      [TELEGRAM_TOKEN_STORAGE_KEY]: trimmed,
    });
  }

  async clearToken(): Promise<void> {
    await this.ensureTrustedContext();
    await browser.storage.session.remove(TELEGRAM_TOKEN_STORAGE_KEY);
  }

  async hasToken(): Promise<boolean> {
    return (await this.getToken()) !== null;
  }
}
