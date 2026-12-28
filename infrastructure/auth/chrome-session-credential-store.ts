import { browser } from 'wxt/browser';
import {
  fireAntCredentialSchema,
  type FireAntCredentialRecord,
  type FireAntCredentialStore,
} from '@/collectors/adapters/fireant';

const FIREANT_CREDENTIAL_STORAGE_KEY = 'fireant.authorized_credential';

export class ChromeSessionCredentialStore implements FireAntCredentialStore {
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

  async get(): Promise<FireAntCredentialRecord | null> {
    await this.ensureTrustedContext();
    const raw = await browser.storage.session.get(
      FIREANT_CREDENTIAL_STORAGE_KEY,
    );
    const value: unknown = raw[FIREANT_CREDENTIAL_STORAGE_KEY];
    if (value === undefined || value === null) {
      return null;
    }
    const parsed = fireAntCredentialSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  }

  async set(record: FireAntCredentialRecord): Promise<void> {
    await this.ensureTrustedContext();
    const validated = fireAntCredentialSchema.parse(record);
    await browser.storage.session.set({
      [FIREANT_CREDENTIAL_STORAGE_KEY]: validated,
    });
  }

  async clear(): Promise<void> {
    await this.ensureTrustedContext();
    await browser.storage.session.remove(FIREANT_CREDENTIAL_STORAGE_KEY);
  }
}
