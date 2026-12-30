import { useRef, useState, useSyncExternalStore } from 'react';
import { createDataExplorerStore, DATA_PAGE_SIZE } from '../data-explorer-store';
import { subscribeDashboardRefresh } from '@/infrastructure/browser/live-record-refresh';
import { isVerifiedDeliveryRecord, type AuthorizedSocialTarget, type FinancialRecord } from '@/core/contracts';

import { getRelatedRecordRoot } from '@/core/contracts/record-relations';
import { getTelegramRecordLinks } from '@/core/contracts/telegram-provenance';
import { getFacebookRecordLink } from '@/core/contracts/facebook-provenance';
import {
  getPersistedRecord,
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

export const DataExplorerScreen = ({active,socialTargets}: {readonly active: boolean; readonly socialTargets: readonly AuthorizedSocialTarget[]}) => {
  const [store] = useState(() => createDataExplorerStore({ read:listPersistedRecords, subscribeRefresh:subscribeDashboardRefresh }));
  const {records,totalInDb,hasLoaded,hasMore,isLoading,error,query} = useSyncExternalStore(active ? store.subscribeActive : store.subscribe,store.getSnapshot,store.getSnapshot);
  const {sourceId:sourceFilter,contentType:typeFilter,verifiedOnly} = query;
  const [search, setSearch] = useState('');
  const [timeRange, setTimeRange] = useState<TimeRangeFilter>('all');
  const [selected, setSelected] = useState<FinancialRecord | null>(null);
  const [versions, setVersions] = useState<readonly RecordVersionItem[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [relatedComments, setRelatedComments] = useState<
    readonly FinancialRecord[]
  >([]);

  const detailGeneration=useRef(0);
  const loadDetail=async(record:FinancialRecord):Promise<void>=>{
    const generation=++detailGeneration.current;
    const root = getRelatedRecordRoot(record);
    const fetchRelatedComments = async (): Promise<readonly FinancialRecord[]> => {
      if (!root) return [];
      const items: FinancialRecord[] = [];
      let offset = 0;
      let hasMore = true;
      while (hasMore) {
        const page = await listPersistedRecords({
          offset, limit: DATA_PAGE_SIZE, sourceId: record.sourceId, contentType: 'comment',
          relatedRoot: root, verifiedOnly, excludeMock: true, order: 'published_desc',
        });
        if (!page.ok) break;
        items.push(...page.data.items);
        offset += page.data.items.length;
        hasMore = page.data.hasMore && page.data.items.length > 0;
      }
      return items;
    };
    const [versionsRes,comments,latest] = await Promise.all([
      listRecordVersions(record.id),
      fetchRelatedComments(),
      getPersistedRecord(record.id),
    ]);
    if(generation!==detailGeneration.current) return;
    if(latest.ok&&latest.data.record) setSelected(latest.data.record);
    setLoadingVersions(false);
    if (versionsRes.ok) {
      setVersions(versionsRes.data.versions);
    }
    setRelatedComments(getRelatedArticleComments(record, comments));
  };
  const handleOpenDetail=async(record:FinancialRecord):Promise<void>=>{
    setSelected(record);
    setVersions([]);
    setRelatedComments([]);
    setLoadingVersions(true);
    store.setDetailRefresh(()=>{void loadDetail(record);});
    await loadDetail(record);
  };
  const closeDetail=():void=>{
    detailGeneration.current++;
    store.setDetailRefresh(null);
    setSelected(null);
  };

  if (selected) {
    const meta = getSourcePresentation(selected.sourceId);
    const images = getRecordImageUrls(selected);
    const telegramLinks = selected.sourceId === 'telegram' ? getTelegramRecordLinks(selected) : null;
    const facebookLink=selected.sourceId==='facebook'?getFacebookRecordLink(selected):null;
    const originalUrl = telegramLinks ? telegramLinks.message : selected.sourceId==='facebook'?facebookLink?.itemUrl??null:selected.canonicalUrl;
    const engagement = [['Lượt xem',selected.metadata['viewCount']],['Chia sẻ',selected.metadata['shareCount']],['Số bình luận trên bài',selected.metadata['commentCount']]] as const;
    const rawReactions=selected.metadata['reactions'];
    const reactions=Array.isArray(rawReactions) ? rawReactions.flatMap((reaction)=>{
      if (reaction!==null && typeof reaction==='object' && !Array.isArray(reaction) && typeof reaction['label']==='string' && typeof reaction['count']==='number') return [reaction['label']+': '+reaction['count'].toLocaleString('vi-VN')];
      return [];
    }) : [];
    const relatedIds = new Set(relatedComments.map((item) => item.externalId));
    const rootComments = relatedComments.filter((item) => {
      const parent = item.metadata['parentCommentExternalId'];
      return getCommentSubtype(item) !== 'reply' || typeof parent !== 'string' || !relatedIds.has(parent);
    });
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
          onClick={closeDetail}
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
            {selected.publishedAt ? 'Đăng: ' + formatDateTime(selected.publishedAt) : 'Chưa xác minh thời gian đăng'}
            {' · Thu thập: ' + formatDateTime(selected.firstCollectedAt)}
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
            {selected.content ?? (selected.metadata['hasMedia'] === true ? 'Tin nhắn có ảnh/video; mở nguồn gốc để xem nội dung đa phương tiện.' : 'Không có nội dung chi tiết.')}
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

          {telegramLinks && (
            <div className="row-list">
              <span className="row-sub">ID nhóm/kênh: {String(selected.metadata['containerId'] ?? 'Chưa xác định')}</span>
              <span className="row-sub">ID tin nhắn/bài viết: {selected.externalId ?? 'Chưa xác định'}</span>
              <span className="row-sub">Chỉ số tại phiên bản đã lưu (không phải số liệu trực tiếp).</span>
              {engagement.map(([label,count])=>typeof count==='number'&&<span key={label} className="row-sub">{label}: {count.toLocaleString('vi-VN')}</span>)}
              {reactions.length>0&&<span className="row-sub">Cảm xúc: {reactions.join(' · ')}</span>}
              {!isVerifiedDeliveryRecord(selected) && <span className="row-sub">Bản ghi cũ chưa đủ bằng chứng nguồn, cần thu thập lại.</span>}
              {!telegramLinks.message && <span className="row-sub">Chưa có liên kết tin nhắn đáng tin cậy; đối chiếu bằng ID trong nhóm.</span>}
              {telegramLinks.conversation && (
                <a href={telegramLinks.conversation} target="_blank" rel="noopener noreferrer" className="detail-link">
                  <span>Mở nhóm/kênh trên Telegram Web</span><ExternalLinkIcon />
                </a>
              )}
              {telegramLinks.parent && (
                <a href={telegramLinks.parent} target="_blank" rel="noopener noreferrer" className="detail-link">
                  <span>Mở bài viết chứa bình luận</span><ExternalLinkIcon />
                </a>
              )}
            </div>
          )}
          {(selected.sourceId==='facebook'||selected.sourceId==='zalo')&&(
            <div className="row-list">
              <span className="row-sub">ID trang/nhóm: {String(selected.metadata['containerId'] ?? 'Chưa xác định')}</span>
              <span className="row-sub">ID bài viết/bình luận/tin nhắn: {selected.externalId??'Chưa xác định'}</span>
              {!isVerifiedDeliveryRecord(selected)&&<span className="row-sub">Bản ghi chưa đủ bằng chứng nguồn, cần thu thập lại.</span>}
              {selected.sourceId==='zalo'&&<span className="row-sub">Zalo Web chưa cung cấp liên kết trực tiếp đã xác minh cho tin nhắn; đối chiếu bằng ID nhóm và tin nhắn.</span>}
              {selected.sourceId==='facebook'&&!facebookLink&&<span className="row-sub">Chưa có permalink Facebook khớp ID.</span>}
              {facebookLink?.commentId&&<a href={facebookLink.postUrl} target="_blank" rel="noopener noreferrer" className="detail-link">
                <span>Mở bài viết chứa bình luận</span><ExternalLinkIcon/>
              </a>}
            </div>
          )}
          {originalUrl && (
            <a
              href={originalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="detail-link"
            >
              <span>{telegramLinks ? 'Mở đúng tin nhắn/bài viết trên Telegram' : selected.sourceId==='facebook'&&selected.type==='comment'?'Mở bình luận gốc':'Mở bài viết gốc'}</span>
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

        {(selected.type === 'news' || selected.type === 'post') && relatedComments.length > 0 && (
          <section className="surface-card">
            <h3 className="card-title">
              Bình luận liên quan ({relatedComments.length}) · Mới nhất trước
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
                        {comment.publishedAt ? formatDateTime(comment.publishedAt) : 'Chưa xác minh thời gian đăng'}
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
                                  {reply.publishedAt ? formatDateTime(reply.publishedAt) : 'Chưa xác minh thời gian đăng'}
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
              store.setQuery({sourceId:nextSource,containerId:''});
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

          {(sourceFilter==='telegram'||sourceFilter==='facebook'||sourceFilter==='zalo') && (
            <select aria-label="Lọc theo trang/nhóm/kênh" className="select"
              value={query.containerId ?? ''} onChange={(event)=>store.setQuery({containerId:event.target.value})}>
              <option value="">Tất cả trang/nhóm/kênh</option>
              {socialTargets.filter(target=>target.source===sourceFilter).map((target)=><option key={target.containerId} value={target.containerId}>
                {target.displayName ?? target.containerId} ({target.containerId})
              </option>)}
            </select>
          )}
          <select
            aria-label="Lọc theo loại"
            className="select"
            value={typeFilter}
            onChange={(event) => {
              const nextType = event.target.value;
              store.setQuery({contentType:nextType});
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
            aria-label="Lọc theo thời gian thu thập"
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

          <select
            aria-label="Trạng thái xác minh"
            className="select"
            value={verifiedOnly ? 'verified' : 'all'}
            onChange={(event) => {
              const nextVerifiedOnly = event.target.value === 'verified';
              store.setQuery({verifiedOnly:nextVerifiedOnly});
            }}
          >
            <option value="verified">Đã xác minh</option>
            <option value="all">Tất cả (gồm dữ liệu cũ)</option>
          </select>
        </div>

        <div className="card-header">
          <span className="row-sub">
            Hiển thị {filtered.length} bản ghi thực
            {hasLoaded ? ` (tổng phù hợp: ${totalInDb})` : ''}
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isLoading}
            onClick={() => {
              void store.refresh();
            }}
          >
            {isLoading ? 'Đang tải...' : hasLoaded ? 'Tải lại' : 'Tải dữ liệu'}
          </button>
        </div>
        {hasLoaded && <p className="row-sub">Mới nhất theo thời gian đăng · Bản ghi chưa rõ ngày đăng nằm cuối · Tự cập nhật.</p>}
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
                void store.refresh();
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
                    {meta.label} &middot; {getRecordTypeDisplayLabel(record)} &middot; {isVerifiedDeliveryRecord(record) ? 'Đã xác minh' : 'Chờ rà soát'}
                  </span>
                  <span>
                    {record.publishedAt ? 'Đăng: ' + formatDateTime(record.publishedAt) : 'Chưa rõ thời gian đăng'}
                  </span>
                </div>
                <p className="record-item-title">
                  {record.title ?? 'Không có tiêu đề'}
                </p>
                <span className="row-sub">Thu thập: {formatDateTime(record.firstCollectedAt)}</span>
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
                store.loadMore();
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
