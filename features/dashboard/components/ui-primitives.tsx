import type { ReactNode } from 'react';
import {
  getStatusLabel,
  getStatusTone,
  type NavTab,
} from '../models/ui-models';
import {
  DataIcon,
  ExportIcon,
  HomeIcon,
  MoonIcon,
  RefreshIcon,
  SettingsIcon,
  SourcesIcon,
  SunIcon,
} from './icons';
import { toggleTheme, useTheme } from './theme-store';

export const StatusPill = ({ status }: { readonly status: string }) => {
  const tone = getStatusTone(status);
  return <span className={`pill pill-${tone}`}>{getStatusLabel(status)}</span>;
};

export const KpiCard = ({
  label,
  value,
  hint,
}: {
  readonly label: string;
  readonly value: string | number;
  readonly hint?: string;
}) => (
  <div className="kpi-card">
    <span className="kpi-label">{label}</span>
    <span className="kpi-value">{value}</span>
    {hint && <span className="kpi-hint">{hint}</span>}
  </div>
);

export const EmptyState = ({
  title,
  description,
  action,
}: {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) => (
  <div className="empty-state">
    <p className="empty-title">{title}</p>
    <p className="empty-desc">{description}</p>
    {action}
  </div>
);

export const ErrorBanner = ({
  code,
  message,
}: {
  readonly code?: string;
  readonly message: string;
}) => (
  <div className="error-banner" role="alert">
    {code && <strong className="error-code">{code}</strong>}
    <span>{message}</span>
  </div>
);

export const LoadingSkeleton = () => (
  <div className="skeleton-stack" aria-busy="true" aria-label="Đang tải">
    <div className="skeleton-line skeleton-lg" />
    <div className="skeleton-line" />
    <div className="skeleton-line skeleton-sm" />
  </div>
);

export const AppHeader = ({
  title,
  subtitle,
  isRefreshing,
  onRefresh,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly isRefreshing: boolean;
  readonly onRefresh: () => void;
}) => {
  const theme = useTheme();
  return (
    <header className="app-header">
      <div className="header-text">
        <h1 className="header-title">{title}</h1>
        <p className="header-subtitle">{subtitle}</p>
      </div>
      <div className="header-actions">
        <button
          type="button"
          className="icon-button"
          aria-label="Làm mới dữ liệu"
          title="Làm mới"
          disabled={isRefreshing}
          onClick={onRefresh}
        >
          <RefreshIcon />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={theme === 'light' ? 'Chuyển sang giao diện tối' : 'Chuyển sang giao diện sáng'}
          title={theme === 'light' ? 'Giao diện tối' : 'Giao diện sáng'}
          onClick={toggleTheme}
        >
          {theme === 'light' ? <MoonIcon /> : <SunIcon />}
        </button>
      </div>
    </header>
  );
};

const NAV_ITEMS: readonly {
  readonly id: NavTab;
  readonly label: string;
  readonly renderIcon: () => ReactNode;
}[] = [
  { id: 'overview', label: 'Tổng quan', renderIcon: () => <HomeIcon /> },
  { id: 'sources', label: 'Nguồn', renderIcon: () => <SourcesIcon /> },
  { id: 'data', label: 'Dữ liệu', renderIcon: () => <DataIcon /> },
  { id: 'export', label: 'Xuất file', renderIcon: () => <ExportIcon /> },
  { id: 'settings', label: 'Cài đặt', renderIcon: () => <SettingsIcon /> },
];

export const BottomNav = ({
  activeTab,
  onSelect,
}: {
  readonly activeTab: NavTab;
  readonly onSelect: (tab: NavTab) => void;
}) => (
  <nav className="bottom-nav" aria-label="Điều hướng chính">
    {NAV_ITEMS.map((item) => {
      const isActive = item.id === activeTab;
      return (
        <button
          key={item.id}
          type="button"
          className={`nav-item${isActive ? ' nav-item-active' : ''}`}
          aria-current={isActive ? 'page' : undefined}
          onClick={() => onSelect(item.id)}
        >
          {item.renderIcon()}
          <span className="nav-label">{item.label}</span>
        </button>
      );
    })}
  </nav>
);
