import type { ContentType, FinancialRecord } from '@/core/contracts';
import type { StructuredError } from '@/core/errors';
import type { ListRecordsData, MessageResponse } from '@/infrastructure/messaging';

export const DATA_PAGE_SIZE = 100;

export interface DataExplorerQuery {
  readonly sourceId: string;
  readonly contentType: string;
  readonly verifiedOnly: boolean;
  readonly containerId?: string;
}
interface PageRequest {
  readonly offset: number;
  readonly limit: number;
  readonly sourceId?: string;
  readonly contentType?: ContentType;
  readonly order: 'published_desc';
  readonly excludeMock: boolean;
  readonly verifiedOnly: boolean;
  readonly containerId?: string;
}
interface ExplorerSnapshot {
  readonly query: DataExplorerQuery;
  readonly records: readonly FinancialRecord[];
  readonly totalInDb: number;
  readonly hasLoaded: boolean;
  readonly hasMore: boolean;
  readonly isLoading: boolean;
  readonly error: StructuredError | null;
}
interface StoreDeps {
  readonly read: (request: PageRequest) => Promise<MessageResponse<ListRecordsData>>;
  readonly subscribeRefresh: (callback: () => void) => () => void;
}

const toContentType = (value: string): ContentType | undefined =>
  value === 'news' || value === 'post' || value === 'comment' || value === 'message' || value === 'market_data' ? value : undefined;

export const createDataExplorerStore = (deps: StoreDeps) => {
  let snapshot: ExplorerSnapshot = {
    query: {sourceId:'all',contentType:'all',verifiedOnly:true},
    records: [], totalInDb:0, hasLoaded:false, hasMore:false, isLoading:false, error:null,
  };
  let sequence = 0;
  let pendingRefresh = false;
  let activeCount = 0;
  let stop: (() => void) | null = null;
  let detailRefresh: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const emit = (next: ExplorerSnapshot): void => {
    snapshot = next;
    listeners.forEach((listener) => listener());
  };
  const load = async (query: DataExplorerQuery, append: boolean, desiredCount: number, initial: boolean): Promise<void> => {
    const version = ++sequence;
    const existing = append ? snapshot.records : [];
    emit({...snapshot,query,isLoading:true,error:null,...(initial ? {records:[],hasLoaded:false,totalInDb:0,hasMore:false} : {})});
    const records = new Map(existing.map(record=>[record.id,record]));
    let offset = append ? existing.length : 0;
    let total = snapshot.totalInDb;
    let more = true;
    let failure: StructuredError | null = null;
    const contentType = toContentType(query.contentType);
    do {
      const response = await deps.read({
        offset,limit:DATA_PAGE_SIZE,order:'published_desc',excludeMock:true,verifiedOnly:query.verifiedOnly,
        ...(query.sourceId !== 'all' ? {sourceId:query.sourceId} : {}),
        ...(contentType !== undefined ? {contentType} : {}),
        ...(query.sourceId === 'telegram' && query.containerId ? {containerId:query.containerId} : {}),
      });
      if (version !== sequence) return;
      if (!response.ok) { failure = response.error; break; }
      for (const record of response.data.items) records.set(record.id,record);
      total = response.data.total;
      offset += response.data.items.length;
      more = response.data.hasMore && response.data.items.length > 0;
    } while (!append && more && offset < desiredCount);
    if (version !== sequence) return;
    emit({...snapshot,isLoading:false,hasLoaded:true,error:failure,
      ...(failure ? {} : {records:[...records.values()],totalInDb:total,hasMore:more})});
    if (pendingRefresh && activeCount > 0) { pendingRefresh=false; void refresh(); }
  };
  const refresh = async (): Promise<void> => {
    if (snapshot.isLoading) { pendingRefresh = true; return; }
    detailRefresh?.();
    await load(snapshot.query,false,Math.max(DATA_PAGE_SIZE,snapshot.records.length),false);
  };
  const setQuery = (change: Partial<DataExplorerQuery>): void => {
    pendingRefresh = false;
    void load({...snapshot.query,...change},false,DATA_PAGE_SIZE,true);
  };
  const loadMore = (): void => {
    if (!snapshot.isLoading && snapshot.hasMore) void load(snapshot.query,true,DATA_PAGE_SIZE,false);
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const subscribeActive = (listener: () => void): (() => void) => {
    const unsubscribe = subscribe(listener);
    activeCount++;
    if (activeCount === 1) {
      stop = deps.subscribeRefresh(() => { void refresh(); });
      void refresh();
    }
    return () => {
      unsubscribe();
      activeCount--;
      if (activeCount === 0) { stop?.(); stop=null; pendingRefresh=false; }
    };
  };
  const setDetailRefresh=(callback:(()=>void)|null):void=>{detailRefresh=callback;};
  return {getSnapshot:()=>snapshot,subscribe,subscribeActive,setQuery,loadMore,refresh,setDetailRefresh};
};
