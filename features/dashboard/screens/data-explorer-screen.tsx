import { useState } from 'react';
import type { ContentType, FinancialRecord } from '@/core/contracts';
import type { StructuredError } from '@/core/errors';
import {
  listPersistedRecords,
  listRecordVersions,
} from '@/infrastructure/browser/runtime-client';
import type { RecordVersionItem } from '@/infrastructure/messaging';
import {
  computeRecordBreakdown,
  filterAndSortRecords,
  formatDateTime,
  getCommentSubtype,
  getRecordImageUrls,
  getRecordSummary,
  getRecordTypeDisplayLabel,
  getRecordVideoUrls,
  getRelatedArticleComments,
  getRelatedCompanies,
  getSourcePresentation,
  getTaggedSymbols,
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

const PAGE_SIZE = 100;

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
  const [relatedComments, setRelatedComments] = useState<
    readonly FinancialRecord[]
  >([]);

  const fetchPage = async (
    offset: number,
    append: boolean,
    nextSource: string = sourceFilter,
    nextType: string = typeFilter,
  ): Promise<void> => {
    setIsLoading(true);
    setError(null);
    const contentTypeParam: ContentType | undefined =
      nextType === 'news' ||
      nextType === 'post' ||
      nextType === 'comment' ||
      nextType === 'message' ||
      nextType === 'market_data'
        ? nextType
        : undefined;
    const response = await listPersistedRecords({
      offset,
      limit: PAGE_SIZE,
      ...(nextSource !== 'all' ? { sourceId: nextSource } : {}),
      ...(contentTypeParam !== undefined
        ? { contentType: contentTypeParam }
        : {}),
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
    setRelatedComments(getRelatedArticleComments(record, records));
    setLoadingVersions(true);
    const [versionsRes, commentsRes] = await Promise.all([
      listRecordVersions(record.id),
      record.type === 'news' && record.externalId
        ? listPersistedRecords({
            offset: 0,
            limit: 100,
            sourceId: record.sourceId,
            contentType: 'comment',
          })
        : Promise.resolve(null),
    ]);
    setLoadingVersions(false);
    if (versionsRes.ok) {
      setVersions(versionsRes.data.versions);
    }
    if (commentsRes && commentsRes.ok) {
      setRelatedComments(
        getRelatedArticleComments(record, commentsRes.data.items),
      );
    }
  };

  if (selected) {
    const meta = getSourcePresentation(selected.sourceId);
    const images = getRecordImageUrls(selected);
    const rootComments = relatedComments.filter(
      (item) => getCommentSubtype(item) !== 'reply',
    );
    const replyMap = new Map<string, FinancialRecord[]>();
    for (const item of relatedComments) {
      if (getCommentSubtype(item) === 'reply') {
        const parentExtId = item.metadata['parentCommentExternalId'];
        if (typeof parentExtId === 'string' && parentExtId.length > 0) {
          const existing = replyMap.get(parentExtId) ?? [];
          existing.push(item);
          replyMap.set(parentExtId, existing);
        }
      }
    }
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
            <span>{getRecordTypeDisplayLabel(selected)}</span>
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

          {getRecordVideoUrls(selected).length > 0 && (
            <div className="row-list">
              {getRecordVideoUrls(selected).map((videoUrl) => (
                <a
                  key={videoUrl}
                  href={videoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="detail-link"
                >
                  <span>Mở video gốc</span>
                  <ExternalLinkIcon />
                </a>
              ))}
            </div>
          )}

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

        {(getTaggedSymbols(selected).length > 0 ||
          getRelatedCompanies(selected).length > 0) && (
          <section className="surface-card">
            <h3 className="card-title">Mã &amp; Doanh nghiệp liên quan</h3>
            {getTaggedSymbols(selected).length > 0 && (
              <div className="row-list">
                <span className="row-sub">
                  Mã: {getTaggedSymbols(selected).join(', ')}
                </span>
              </div>
            )}
            {getRelatedCompanies(selected).length > 0 && (
              <div className="row-list">
                {getRelatedCompanies(selected).map((company) => (
                  <div
                    key={`${company.exchange ?? 'UNK'}:${company.symbol}`}
                    className="list-row"
                  >
                    <div className="row-text">
                      <span className="row-title">
                        {company.symbol}
                        {company.exchange ? ` · ${company.exchange}` : ''}
                      </span>
                      {company.companyName && (
                        <span className="row-sub">{company.companyName}</span>
                      )}
                    </div>
                    {company.companyUrl && (
                      <a
                        href={company.companyUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="detail-link"
                      >
                        <ExternalLinkIcon />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {selected.type === 'news' && relatedComments.length > 0 && (
          <section className="surface-card">
            <h3 className="card-title">
              Bình luận liên quan ({rootComments.length})
            </h3>
            <div className="row-list">
              {rootComments.map((comment) => {
                const replies = comment.externalId
                  ? (replyMap.get(comment.externalId) ?? [])
                  : [];
                return (
                  <div key={comment.id} className="list-row">
                    <div className="row-text">
                      <span className="row-title">
                        {comment.author?.displayName ?? 'Ẩn danh'} ·{' '}
                        {formatDateTime(
                          comment.publishedAt ?? comment.firstCollectedAt,
                        )}
                      </span>
                      <span className="row-sub">{comment.content ?? ''}</span>
                      {replies.length > 0 && (
                        <div className="row-list">
                          {replies.map((reply) => (
                            <div key={reply.id} className="list-row">
                              <div className="row-text">
                                <span className="row-title">
                                  Phản hồi ·{' '}
                                  {reply.author?.displayName ?? 'Ẩn danh'} ·{' '}
                                  {formatDateTime(
                                    reply.publishedAt ?? reply.firstCollectedAt,
                                  )}
                                </span>
                                <span className="row-sub">
                                  {reply.content ?? ''}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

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
  const breakdown = computeRecordBreakdown(filtered);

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
            onChange={(event) => {
              const nextSource = event.target.value;
              setSourceFilter(nextSource);
              void fetchPage(0, false, nextSource, typeFilter);
            }}
          >
            <option value="all">Tất cả nguồn</option>
            <option value="cafef">CafeF</option>
            <option value="fireant">FireAnt</option>
            <option value="24hmoney">24HMoney</option>
            <option value="telegram">Telegram</option>
            <option value="facebook">Facebook</option>
            <option value="zalo">Zalo</option>
          </select>

          <select
            aria-label="Lọc theo loại"
            className="select"
            value={typeFilter}
            onChange={(event) => {
              const nextType = event.target.value;
              setTypeFilter(nextType);
              void fetchPage(0, false, sourceFilter, nextType);
            }}
          >
            <option value="all">Mọi loại</option>
            <option value="news">Tin tức</option>
            <option value="post">Bài viết</option>
            <option value="comment">Bình luận</option>
            <option value="message">Tin nhắn</option>
            <option value="market_data">Thị trường</option>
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
        {hasLoaded && (
          <div className="row-sub">
            Tin tức: {breakdown.articles} · Cộng đồng: {breakdown.communityPosts}{' '}
            · KOL: {breakdown.kol} · Shorts: {breakdown.shorts} · BL cổ phiếu:{' '}
            {breakdown.stockComments} · BL bài viết: {breakdown.articleComments}{' '}
            · Phản hồi: {breakdown.replies}
          </div>
        )}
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
                    {meta.label} &middot; {getRecordTypeDisplayLabel(record)}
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
