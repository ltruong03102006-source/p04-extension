import { useState } from 'react';
import type { FinancialRecord } from '@/core/contracts';
import type { StructuredError } from '@/core/errors';
import {
  listPersistedRecords,
  listRecordVersions,
} from '@/infrastructure/browser/runtime-client';
import type { RecordVersionItem } from '@/infrastructure/messaging';
import {
  filterAndSortRecords,
  formatDateTime,
  getContentTypeLabel,
  getRecordImageUrls,
  getRecordSummary,
  getSourcePresentation,
  type TimeRangeFilter,
} from '../models/ui-models';
import {
  ChevronLeftIcon,
  ExternalLinkIcon,
  SearchIcon,
} from '../components/icons';
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
} from '../components/ui-primitives';

const PAGE_SIZE = 20;

export const DataExplorerScreen = () => {
  const [records, setRecords] = useState<readonly FinancialRecord[]>([]);
  const [totalInDb, setTotalInDb] = useState(0);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<StructuredError | null>(null);

  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [timeRange, setTimeRange] = useState<TimeRangeFilter>('all');

  const [selected, setSelected] = useState<FinancialRecord | null>(null);
  const [versions, setVersions] = useState<readonly RecordVersionItem[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);

  const fetchPage = async (offset: number, append: boolean): Promise<void> => {
    setIsLoading(true);
    setError(null);
    const response = await listPersistedRecords({
      offset,
      limit: PAGE_SIZE,
      ...(sourceFilter !== 'all' ? { sourceId: sourceFilter } : {}),
    });
    setIsLoading(false);
    setHasLoaded(true);
    if (!response.ok) {
      setError(response.error);
      return;
    }
    setTotalInDb(response.data.total);
    setHasMore(response.data.hasMore);
    setRecords((prev) =>
      append ? [...prev, ...response.data.items] : response.data.items,
    );
  };

  const handleOpenDetail = async (record: FinancialRecord): Promise<void> => {
    setSelected(record);
    setVersions([]);
    setLoadingVersions(true);
    const response = await listRecordVersions(record.id);
    setLoadingVersions(false);
    if (response.ok) {
      setVersions(response.data.versions);
    }
  };

  if (selected) {
    const meta = getSourcePresentation(selected.sourceId);
    const images = getRecordImageUrls(selected);
    return (
      <>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => setSelected(null)}
        >
          <ChevronLeftIcon />
          <span>Quay lại danh sách</span>
        </button>

        <article className="surface-card">
          <div className="record-item-top">
            <span className="pill pill-info">{meta.label}</span>
            <span>{getContentTypeLabel(selected.type)}</span>
          </div>
          <h2 className="card-title">{selected.title ?? 'Không có tiêu đề'}</h2>
          <span className="row-sub">
            {formatDateTime(selected.publishedAt ?? selected.firstCollectedAt)}
            {selected.author?.displayName
              ? ` · ${selected.author.displayName}`
              : ''}
          </span>

          {images.length > 0 && (
            <img
              src={images[0]}
              alt={selected.title ?? 'Ảnh bài viết'}
              className="detail-image"
            />
          )}

          <div className="detail-body">
            {selected.content ?? 'Không có nội dung chi tiết.'}
          </div>

          {selected.canonicalUrl && (
            <a
              href={selected.canonicalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="detail-link"
            >
              <span>Mở bài viết gốc</span>
              <ExternalLinkIcon />
            </a>
          )}
        </article>

        <section className="surface-card">
          <details className="disclosure">
            <summary>Lịch sử phiên bản ({versions.length || selected.version})</summary>
            <div className="disclosure-body">
              {loadingVersions ? (
                <LoadingSkeleton />
              ) : versions.length === 0 ? (
                <p className="row-sub">Chưa có lịch sử phiên bản.</p>
              ) : (
                <div className="row-list">
                  {versions.map((ver) => (
                    <div key={`${ver.recordId}-v${ver.version}`} className="list-row">
                      <div className="row-text">
                        <span className="row-title">Phiên bản {ver.version}</span>
                        <span className="row-sub">
                          {formatDateTime(ver.recordedAt)}
                        </span>
                      </div>
                      <span className="pill pill-neutral">v{ver.version}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </details>
        </section>

        <section className="surface-card">
          <details className="disclosure">
            <summary>Dữ liệu JSON gốc</summary>
            <div className="disclosure-body">
              <pre className="json-box">
                {JSON.stringify(selected, null, 2)}
              </pre>
            </div>
          </details>
        </section>
      </>
    );
  }

  const filtered = filterAndSortRecords(records, {
    search,
    sourceId: sourceFilter,
    contentType: typeFilter,
    timeRange,
    includeMock: false,
  });

  return (
    <>
      <div className="surface-card">
        <div className="search-wrap">
          <span className="search-icon">
            <SearchIcon />
          </span>
          <input
            type="search"
            className="input search-input"
            aria-label="Tìm kiếm bản ghi"
            placeholder="Tìm theo tiêu đề hoặc nội dung..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>

        <div className="filter-grid">
          <select
            aria-label="Lọc theo nguồn"
            className="select"
            value={sourceFilter}
            onChange={(event) => setSourceFilter(event.target.value)}
          >
            <option value="all">Tất cả nguồn</option>
            <option value="cafef">CafeF</option>
            <option value="fireant">FireAnt</option>
            <option value="24hmoney">24HMoney</option>
          </select>

          <select
            aria-label="Lọc theo loại"
            className="select"
            value={typeFilter}
            onChange={(event) => setTypeFilter(event.target.value)}
          >
            <option value="all">Mọi loại</option>
            <option value="news">Tin tức</option>
            <option value="post">Bài viết</option>
            <option value="comment">Bình luận</option>
          </select>

          <select
            aria-label="Lọc theo thời gian"
            className="select"
            value={timeRange}
            onChange={(event) => {
              const v = event.target.value;
              setTimeRange(v === 'today' || v === '7d' ? v : 'all');
            }}
          >
            <option value="all">Mọi lúc</option>
            <option value="today">Hôm nay</option>
            <option value="7d">7 ngày</option>
          </select>
        </div>

        <div className="card-header">
          <span className="row-sub">
            Hiển thị {filtered.length} bản ghi thực
            {hasLoaded ? ` (tổng DB: ${totalInDb})` : ''}
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isLoading}
            onClick={() => {
              void fetchPage(0, false);
            }}
          >
            {isLoading ? 'Đang tải...' : hasLoaded ? 'Tải lại' : 'Tải dữ liệu'}
          </button>
        </div>
      </div>

      {error && <ErrorBanner code={error.code} message={error.message} />}

      {!hasLoaded && !isLoading ? (
        <EmptyState
          title="Sẵn sàng khám phá dữ liệu"
          description="Bấm Tải dữ liệu để đọc các bản ghi đã lưu trong IndexedDB."
          action={
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                void fetchPage(0, false);
              }}
            >
              Tải dữ liệu
            </button>
          }
        />
      ) : isLoading && records.length === 0 ? (
        <div className="surface-card">
          <LoadingSkeleton />
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          title="Không có bản ghi phù hợp"
          description="Thử thay đổi bộ lọc hoặc chạy thu thập dữ liệu mới."
        />
      ) : (
        <>
          {filtered.map((record) => {
            const meta = getSourcePresentation(record.sourceId);
            const excerpt = getRecordSummary(record);
            return (
              <button
                key={record.id}
                type="button"
                className="record-item"
                onClick={() => {
                  void handleOpenDetail(record);
                }}
              >
                <div className="record-item-top">
                  <span>
                    {meta.label} &middot; {getContentTypeLabel(record.type)}
                  </span>
                  <span>
                    {formatDateTime(
                      record.publishedAt ?? record.firstCollectedAt,
                    )}
                  </span>
                </div>
                <p className="record-item-title">
                  {record.title ?? 'Không có tiêu đề'}
                </p>
                {excerpt && <p className="record-item-excerpt">{excerpt}</p>}
              </button>
            );
          })}

          {hasMore && (
            <button
              type="button"
              className="btn btn-secondary btn-block"
              disabled={isLoading}
              onClick={() => {
                void fetchPage(records.length, true);
              }}
            >
              {isLoading ? 'Đang tải thêm...' : 'Tải thêm'}
            </button>
          )}
        </>
      )}
    </>
  );
};
