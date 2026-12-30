import { useState } from 'react';
import type { SocialSourceDetails } from '../status-store';
import { FacebookSourcePanel } from './facebook-source-panel';
import { TelegramSourcePanel } from './telegram-source-panel';
import { ZaloSourcePanel } from './zalo-source-panel';

type SocialFilterTab = 'all' | 'telegram' | 'facebook' | 'zalo';
type SocialSourceState = { readonly sourceId: Exclude<SocialFilterTab, 'all'>; readonly enabled: boolean; readonly status: string };

const SOCIAL_TABS: readonly {
  readonly id: SocialFilterTab;
  readonly label: string;
}[] = [
  { id: 'all', label: 'Tất cả' },
  { id: 'telegram', label: 'Telegram' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'zalo', label: 'Zalo' },
];

export interface SocialDashboardSectionProps {
  readonly recordsBySource: Readonly<Record<string, number>>;
  readonly sourceStates: readonly SocialSourceState[];
  readonly sourceDetails?: SocialSourceDetails | undefined;
}

export const SocialDashboardSection = ({
  recordsBySource,
  sourceStates,
  sourceDetails,
}: SocialDashboardSectionProps) => {
  const [activeTab, setActiveTab] = useState<SocialFilterTab>('all');

  const telegramCount = recordsBySource.telegram ?? 0;
  const facebookCount = recordsBySource.facebook ?? 0;
  const zaloCount = recordsBySource.zalo ?? 0;
  const totalSocialRecords = telegramCount + facebookCount + zaloCount;

  return (
    <section className="surface-card">
      <div className="card-header">
        <div className="row-text">
          <h2 className="card-title">Mạng xã hội</h2>
          <span className="row-sub">
            Quản lý tập trung Telegram, Facebook và Zalo
          </span>
        </div>
      </div>

      <dl className="kv-grid">
        <div className="kv-item">
          <dt>Số nguồn</dt>
          <dd>3</dd>
        </div>
        <div className="kv-item">
          <dt>Tổng bản ghi</dt>
          <dd>{totalSocialRecords}</dd>
        </div>
        <div className="kv-item">
          <dt>Telegram</dt>
          <dd>{telegramCount}</dd>
        </div>
        <div className="kv-item">
          <dt>Facebook / Zalo</dt>
          <dd>
            {facebookCount} / {zaloCount}
          </dd>
        </div>
      </dl>

      <div className="action-row" role="tablist" aria-label="Bộ lọc mạng xã hội">
        {SOCIAL_TABS.map((tab) => {
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              className={
                isSelected ? 'btn btn-primary' : 'btn btn-secondary'
              }
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {(activeTab === 'all' || activeTab === 'telegram') && (
        <TelegramSourcePanel liveStatus={sourceDetails?.telegram} sourceState={sourceStates.find((item) => item.sourceId === 'telegram')} />
      )}
      {(activeTab === 'all' || activeTab === 'facebook') && (
        <FacebookSourcePanel liveStatus={sourceDetails?.facebook} sourceState={sourceStates.find((item) => item.sourceId === 'facebook')} />
      )}
      {(activeTab === 'all' || activeTab === 'zalo') && <ZaloSourcePanel liveStatus={sourceDetails?.zalo} sourceState={sourceStates.find((item) => item.sourceId === 'zalo')} />}
    </section>
  );
};
