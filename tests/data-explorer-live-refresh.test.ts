import { describe, expect, it, vi } from 'vitest';
import { createDataExplorerStore } from '@/features/dashboard/data-explorer-store';
import { toFinancialRecordFromSocial, type FinancialRecord } from '@/core/contracts';
import { normalizeTelegramWebItem } from '@/collectors/adapters/telegram';

const stamp='2026-12-30T13:30:00.000Z';
const row=(id:string):FinancialRecord=>{
  const record=normalizeTelegramWebItem({externalId:id,webChatId:'-100123',containerName:'Trade Coin',chatType:'channel',text:'Post '+id,publishedAt:stamp,updatedAt:null,replyToMessageId:null,hasMedia:false,isEdited:false,sourceUrl:'https://web.telegram.org/a/#-100123?msg='+id},{collectedAt:stamp,selectorProfile:'fixture'});
  if(!record)throw new Error('missing record');
  return toFinancialRecordFromSocial(record);
};

describe('Data Explorer automatic refresh',()=>{
  it('loads on opening, refreshes automatically without a manual button and preserves selected filters',async()=>{
    let rows:FinancialRecord[]=[row('1')];
    let refresh:()=>void=()=>undefined;
    const stop=vi.fn();
    const read=vi.fn(async(request:{offset:number;limit:number})=>({ok:true as const,data:{items:rows.slice(request.offset,request.offset+request.limit),total:rows.length,limit:request.limit,offset:request.offset,hasMore:request.offset+request.limit<rows.length}}));
    const store=createDataExplorerStore({read,subscribeRefresh:callback=>{refresh=callback;return stop;}});
    const deactivate=store.subscribeActive(()=>undefined);
    await vi.waitFor(()=>expect(store.getSnapshot().totalInDb).toBe(1));
    store.setQuery({sourceId:'telegram',contentType:'post',containerId:'-100123'});
    await vi.waitFor(()=>expect(store.getSnapshot().isLoading).toBe(false));
    rows=[row('2'),...rows];
    refresh();
    await vi.waitFor(()=>expect(store.getSnapshot().totalInDb).toBe(2));
    expect(store.getSnapshot().records[0]?.externalId).toBe('2');
    expect(read.mock.calls.at(-1)?.[0]).toMatchObject({sourceId:'telegram',contentType:'post',containerId:'-100123',verifiedOnly:true,order:'published_desc'});
    deactivate();expect(stop).toHaveBeenCalledOnce();
  });

  it('refreshes all already loaded pages without losing the selected query or duplicating records',async()=>{
    let rows=Array.from({length:150},(_,index)=>row(String(150-index)));
    let refresh:()=>void=()=>undefined;
    const store=createDataExplorerStore({read:async(request)=>({ok:true,data:{items:rows.slice(request.offset,request.offset+request.limit),total:rows.length,limit:request.limit,offset:request.offset,hasMore:request.offset+request.limit<rows.length}}),subscribeRefresh:cb=>{refresh=cb;return()=>undefined;}});
    const stop=store.subscribeActive(()=>undefined);
    await vi.waitFor(()=>expect(store.getSnapshot().records.length).toBe(100));
    store.loadMore();
    await vi.waitFor(()=>expect(store.getSnapshot().records.length).toBe(150));
    rows=[row('151'),...rows];
    refresh();
    await vi.waitFor(()=>expect(store.getSnapshot().records.length).toBe(151));
    expect(new Set(store.getSnapshot().records.map(record=>record.id)).size).toBe(151);
    stop();
  });
});
