import { useState } from 'react';
import { requestDashboardRefresh } from '@/infrastructure/browser/live-record-refresh';
import { AppHeader, BottomNav } from '@/features/dashboard/components/ui-primitives';
import type { NavTab } from '@/features/dashboard/models/ui-models';
import { DataExplorerScreen } from '@/features/dashboard/screens/data-explorer-screen';
import { ExportScreen } from '@/features/dashboard/screens/export-screen';
import { OverviewScreen } from '@/features/dashboard/screens/overview-screen';
import { SettingsScreen } from '@/features/dashboard/screens/settings-screen';
import { SourcesScreen } from '@/features/dashboard/screens/sources-screen';
import {

  useExtensionSnapshot,
} from '@/features/dashboard/status-store';

const TAB_TITLES: Record<NavTab, { readonly title: string; readonly subtitle: string }> = {
  overview: {
    title: 'Financial Data Collector',
    subtitle: 'Tổng quan hệ thống thu thập',
  },
  sources: {
    title: 'Nguồn dữ liệu',
    subtitle: 'Quản lý kết nối và xác thực',
  },
  data: {
    title: 'Dữ liệu',
    subtitle: 'Khám phá và xem chi tiết bản ghi',
  },
  export: {
    title: 'Xuất file',
    subtitle: 'Quản lý xuất JSON và JSONL',
  },
  settings: {
    title: 'Cài đặt',
    subtitle: 'Lưu trữ, nhật ký và công cụ',
  },
};

export const App = () => {
  const snapshot = useExtensionSnapshot();
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const header = TAB_TITLES[activeTab];

  return (
    <div className="app-shell">
      <AppHeader
        title={header.title}
        subtitle={header.subtitle}
        isRefreshing={snapshot.phase === 'loading'}
        onRefresh={() => {
          requestDashboardRefresh();
        }}
      />

      <main className="app-content">
        <div className="screen" hidden={activeTab !== 'overview'}>
          <OverviewScreen snapshot={snapshot} onNavigate={setActiveTab} />
        </div>
        <div className="screen" hidden={activeTab !== 'sources'}>
          <SourcesScreen snapshot={snapshot} />
        </div>
        <div className="screen" hidden={activeTab !== 'data'}>
          <DataExplorerScreen active={activeTab === 'data'} socialTargets={[...(snapshot.socialDetails?.telegram?.targets??[]),...(snapshot.socialDetails?.facebook?.targets??[]),...(snapshot.socialDetails?.zalo?.targets??[])]} />
        </div>
        <div className="screen" hidden={activeTab !== 'export'}>
          <ExportScreen snapshot={snapshot} />
        </div>
        <div className="screen" hidden={activeTab !== 'settings'}>
          <SettingsScreen snapshot={snapshot} />
        </div>
      </main>

      <BottomNav activeTab={activeTab} onSelect={setActiveTab} />
    </div>
  );
};
