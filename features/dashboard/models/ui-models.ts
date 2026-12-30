import type { FinancialRecord } from '@/core/contracts';
import { compareRecordsByPublication } from '@/core/contracts/record-order';
import { getRelatedRecordRoot, matchesRelatedRecordRoot } from '@/core/contracts/record-relations';

export type NavTab = 'overview' | 'sources' | 'data' | 'export' | 'settings';

export type TimeRangeFilter = 'all' | 'today' | '7d';

export interface SourcePresentation {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly accent: string;
  readonly description: string;
}

export const SOURCE_PRESENTATIONS: Record<string, SourcePresentation> = {
  cafef: {
    id: 'cafef',
    label: 'CafeF',
    shortLabel: 'CF',
    accent: '#2563eb',
    description: 'Tin tức thị trường, doanh nghiệp và tài chính (RSS 2.0).',
  },
  fireant: {
    id: 'fireant',
    label: 'FireAnt',
    shortLabel: 'FA',
    accent: '#ea580c',
    description: 'Tin tức công khai (Sitemap XML) và xác thực API tùy chọn.',
  },
  '24hmoney': {
    id: '24hmoney',
    label: '24HMoney',
    shortLabel: '24H',
    accent: '#16a34a',
    description: 'Tin tức chứng khoán, tài chính và kinh doanh công khai.',
  },
  telegram: {
    id: 'telegram',
    label: 'Telegram',
    shortLabel: 'TG',
    accent: '#0284c7',
    description: 'Tin nhắn, bài đăng và bình luận từ kênh/nhóm Telegram Web A và kênh công khai.',
  },
  facebook: {
    id: 'facebook',
    label: 'Facebook',
    shortLabel: 'FB',
    accent: '#1877f2',
    description: 'Bài viết và bình luận từ Page/Group Facebook được phép theo dõi.',
  },
  zalo: {
    id: 'zalo',
    label: 'Zalo',
    shortLabel: 'ZL',
    accent: '#0068ff',
    description: 'Zalo Web đang chờ xác minh nhóm và định danh tin nhắn trước khi lưu dữ liệu.',
  },
  mock: {
    id: 'mock',
    label: 'Mock (Thử nghiệm)',
    shortLabel: 'MK',
    accent: '#6b7280',
    description: 'Dữ liệu giả lập phục vụ kiểm thử nội bộ.',
  },
};

export const getSourcePresentation = (sourceId: string): SourcePresentation =>
  SOURCE_PRESENTATIONS[sourceId] ?? {
    id: sourceId,
    label: sourceId,
    shortLabel: sourceId.slice(0, 2).toUpperCase(),
    accent: '#4f46e5',
    description: 'Nguồn dữ liệu đã đăng ký.',
  };

export const isRealSource = (sourceId: string): boolean => sourceId !== 'mock';

export type CommentSubtype = 'stock_comment' | 'article_comment' | 'reply';

export const getCommentSubtype = (
  record: FinancialRecord,
): CommentSubtype | null => {
  if (record.type !== 'comment') {
    return null;
  }
  const kind = record.metadata['commentKind'];
  if (record.metadata['isReply'] === true) return 'reply';
  if (record.metadata['isComment'] === true || typeof record.metadata['parentPostId'] === 'string') return 'article_comment';
  if (kind === 'reply' || kind === 'article_comment' || kind === 'stock_comment') {
    return kind;
  }
  const feeds = record.metadata['feeds'];
  if (Array.isArray(feeds) && feeds.includes('stock_comments')) {
    return 'stock_comment';
  }
  if (Array.isArray(feeds) && feeds.includes('article_comments')) {
    return record.metadata['parentCommentExternalId'] ? 'reply' : 'article_comment';
  }
  return 'stock_comment';
};

export type MarketDataSubtype = 'stock_price' | 'financial_ratios';

export interface RelatedCompanyDisplay {
  readonly symbol: string;
  readonly exchange: string | null;
  readonly companyName: string | null;
  readonly companyUrl: string | null;
}

export const getMarketDataSubtype = (
  record: FinancialRecord,
): MarketDataSubtype | null => {
  if (record.type !== 'market_data') {
    return null;
  }
  const kind = record.metadata['recordKind'];
  if (kind === 'stock_price' || kind === 'financial_ratios') {
    return kind;
  }
  return null;
};

export const getTaggedSymbols = (
  record: FinancialRecord,
): readonly string[] => {
  const raw = record.metadata['taggedSymbols'];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === 'string');
};

export const getRelatedCompanies = (
  record: FinancialRecord,
): readonly RelatedCompanyDisplay[] => {
  const raw = record.metadata['relatedCompanies'];
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: RelatedCompanyDisplay[] = [];
  for (const item of raw) {
    if (
      item !== null &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      typeof item['symbol'] === 'string'
    ) {
      result.push({
        symbol: item['symbol'],
        exchange:
          typeof item['exchange'] === 'string' ? item['exchange'] : null,
        companyName:
          typeof item['companyName'] === 'string' ? item['companyName'] : null,
        companyUrl:
          typeof item['companyUrl'] === 'string' ? item['companyUrl'] : null,
      });
    }
  }
  return result;
};

export const getRecordFeeds = (record: FinancialRecord): readonly string[] => {
  const raw = record.metadata['feeds'];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === 'string');
};

export const getContentFormat = (record: FinancialRecord): string | null => {
  const raw = record.metadata['contentFormat'];
  return typeof raw === 'string' ? raw : null;
};

export const getRecordVideoUrls = (
  record: FinancialRecord,
): readonly string[] => {
  const raw = record.metadata['videoUrls'];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === 'string');
};

export const getRecordTypeDisplayLabel = (record: FinancialRecord): string => {
  const subtype = getCommentSubtype(record);
  if (subtype === 'reply') {
    return 'Phản hồi';
  }
  if (subtype === 'article_comment') {
    return 'Bình luận bài viết';
  }
  if (subtype === 'stock_comment') {
    return 'Bình luận cổ phiếu';
  }
  const marketSubtype = getMarketDataSubtype(record);
  if (marketSubtype === 'stock_price') {
    return 'Giá cổ phiếu';
  }
  if (marketSubtype === 'financial_ratios') {
    return 'Chỉ số tài chính';
  }
  if (getContentFormat(record) === 'short') {
    return 'Shorts';
  }
  if (record.type === 'post') {
    return 'Bài cộng đồng';
  }
  return getContentTypeLabel(record.type);
};

export const getRelatedArticleComments = (
  article: FinancialRecord,
  allRecords: readonly FinancialRecord[],
): readonly FinancialRecord[] => {
  const root = getRelatedRecordRoot(article);
  if (!root) return [];
  return allRecords
    .filter((record) => {
      if (record.sourceId !== article.sourceId || record.type !== 'comment') {
        return false;
      }
      return matchesRelatedRecordRoot(record, root);
    })
    .sort(compareRecordsByPublication);
};

export const computeRecordBreakdown = (
  records: readonly FinancialRecord[],
): {
  readonly articles: number;
  readonly communityPosts: number;
  readonly kol: number;
  readonly shorts: number;
  readonly stockComments: number;
  readonly articleComments: number;
  readonly replies: number;
} => {
  let articles = 0;
  let communityPosts = 0;
  let kol = 0;
  let shorts = 0;
  let stockComments = 0;
  let articleComments = 0;
  let replies = 0;
  for (const record of records) {
    const feeds = getRecordFeeds(record);
    if (feeds.includes('kol')) {
      kol += 1;
    }
    if (getContentFormat(record) === 'short' || feeds.includes('shorts')) {
      shorts += 1;
    }
    if (record.type === 'comment') {
      const subtype = getCommentSubtype(record);
      if (subtype === 'reply') {
        replies += 1;
      } else if (subtype === 'article_comment') {
        articleComments += 1;
      } else {
        stockComments += 1;
      }
    } else if (record.type === 'post') {
      communityPosts += 1;
    } else {
      articles += 1;
    }
  }
  return {
    articles,
    communityPosts,
    kol,
    shorts,
    stockComments,
    articleComments,
    replies,
  };
};

export const getContentTypeLabel = (type: string): string => {
  const labels: Record<string, string> = {
    news: 'Tin tức',
    post: 'Bài viết',
    comment: 'Bình luận',
    message: 'Tin nhắn',
    announcement: 'Công bố',
    video: 'Video',
    market_data: 'Dữ liệu thị trường',
  };
  return labels[type] ?? type;
};

export const getStatusLabel = (status: string): string => {
  const labels: Record<string, string> = {
    idle: 'Sẵn sàng',
    running: 'Đang chạy',
    collecting: 'Đang thu thập',
    paused: 'Tạm dừng',
    stopped: 'Đã dừng',
    waiting: 'Đang chờ',
    waiting_for_page: 'Chờ mở trang',
    dom_configured: 'DOM đã cấu hình',
    not_configured: 'Chưa cấu hình',
    verification_pending: 'Chờ xác minh',
    not_connected: 'Chưa kết nối',
    rate_limited: 'Giới hạn tần suất',
    unavailable: 'Không khả dụng',
    permission_required: 'Cần cấp quyền',
    authentication_required: 'Cần xác thực',
    disabled: 'Đã tắt',
    error: 'Lỗi',
    completed: 'Hoàn tất',
    failed: 'Thất bại',
    cancelled: 'Đã hủy',
    interrupted: 'Gián đoạn',
    pending: 'Chờ xử lý',
    processing: 'Đang xuất',
    delivered: 'Đã xuất',
    connected: 'Đã kết nối',
    disconnected: 'Chưa kết nối',
    expired: 'Hết hạn',
    ready: 'Sẵn sàng',
  };
  return labels[status] ?? status;
};

export const getStatusTone = (
  status: string,
): 'success' | 'info' | 'warning' | 'danger' | 'neutral' => {
  if (
    status === 'completed' ||
    status === 'delivered' ||
    status === 'connected' ||
    status === 'ready'
  ) {
    return 'success';
  }
  if (
    status === 'running' ||
    status === 'collecting' ||
    status === 'processing' ||
    status === 'idle'
  ) {
    return 'info';
  }
  if (
    status === 'paused' ||
    status === 'waiting' ||
    status === 'waiting_for_page' ||
    status === 'not_configured' ||
    status === 'verification_pending' ||
    status === 'not_connected' ||
    status === 'rate_limited' ||
    status === 'pending' ||
    status === 'permission_required' ||
    status === 'authentication_required' ||
    status === 'expired'
  ) {
    return 'warning';
  }
  if (
    status === 'error' ||
    status === 'failed' ||
    status === 'unavailable' ||
    status === 'interrupted'
  ) {
    return 'danger';
  }
  return 'neutral';
};

export const formatDateTime = (iso: string | null): string => {
  if (!iso) {
    return 'Chưa có';
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return iso;
  }
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));
};

export const formatBytes = (bytes: number | null): string => {
  if (bytes === null) {
    return 'Không rõ';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

export const isTodayIso = (iso: string | null): boolean => {
  if (!iso) {
    return false;
  }
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) {
    return false;
  }
  const now = new Date();
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
};

export const getRecordSummary = (record: FinancialRecord): string => {
  const metaSummary = record.metadata['summary'];
  if (typeof metaSummary === 'string' && metaSummary.trim().length > 0) {
    return metaSummary.trim();
  }
  if (record.content && record.content.trim().length > 0) {
    return record.content.trim().slice(0, 140);
  }
  return '';
};

export const getRecordImageUrls = (
  record: FinancialRecord,
): readonly string[] => {
  const raw = record.metadata['imageUrls'];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === 'string');
};

export const filterAndSortRecords = (
  records: readonly FinancialRecord[],
  options: {
    readonly search: string;
    readonly sourceId: string;
    readonly contentType: string;
    readonly timeRange: TimeRangeFilter;
    readonly includeMock: boolean;
  },
): readonly FinancialRecord[] => {
  const q = options.search.trim().toLowerCase();
  const nowMs = Date.now();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  return [...records]
    .filter((record) => {
      if (!options.includeMock && record.sourceId === 'mock') {
        return false;
      }
      if (
        options.sourceId !== 'all' &&
        record.sourceId !== options.sourceId
      ) {
        return false;
      }
      if (
        options.contentType !== 'all' &&
        record.type !== options.contentType
      ) {
        return false;
      }
      const timestampIso = record.firstCollectedAt;
      if (options.timeRange === 'today' && !isTodayIso(timestampIso)) {
        return false;
      }
      if (options.timeRange === '7d') {
        const ms = Date.parse(timestampIso);
        if (!Number.isFinite(ms) || nowMs - ms > sevenDaysMs) {
          return false;
        }
      }
      if (q.length > 0) {
        const titleMatch = record.title?.toLowerCase().includes(q) ?? false;
        const contentMatch = record.content?.toLowerCase().includes(q) ?? false;
        const sourceMatch = record.sourceId.toLowerCase().includes(q);
        return titleMatch || contentMatch || sourceMatch;
      }
      return true;
    })
    .sort(compareRecordsByPublication);
};

export const computeRealRecordCount = (
  recordsBySource: Record<string, number> | undefined,
): number => {
  if (!recordsBySource) {
    return 0;
  }
  let total = 0;
  for (const [sourceId, count] of Object.entries(recordsBySource)) {
    if (isRealSource(sourceId)) {
      total += count;
    }
  }
  return total;
};
