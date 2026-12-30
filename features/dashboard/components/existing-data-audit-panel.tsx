import { useState } from 'react';
import type { AuditReport } from '@/audit/audit-contracts';
import type { StructuredError } from '@/core/errors';
import { runExistingDataAudit } from '@/infrastructure/browser/runtime-client';
import { ErrorBanner, KpiCard, StatusPill } from './ui-primitives';
import { formatDateTime } from '../models/ui-models';

const PAGE_SIZE=25;
const labels:Record<string,string>={
  verified:'Đủ bằng chứng', 'needs-review':'Cần rà soát', invalid:'Sai dữ liệu', unauthorized:'Ngoài quyền',
  records:'Bản ghi',identities:'Identity',versions:'Phiên bản',checkpoints:'Checkpoint',outbox:'Outbox',deliveries:'Delivery',quarantine:'Cách ly',
};

export const ExistingDataAuditPanel=()=>{
  const [source,setSource]=useState('all');
  const [maxRecords,setMaxRecords]=useState(10000);
  const [report,setReport]=useState<AuditReport|null>(null);
  const [page,setPage]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<StructuredError|null>(null);
  const run=async()=>{
    setBusy(true);setError(null);setReport(null);setPage(0);
    const response=await runExistingDataAudit({maxRecords,...(source==='all'?{}:{sourceId:source})});
    setBusy(false);
    if(!response.ok){setError(response.error);return;}
    setReport(response.data);
  };
  return (
    <section className="surface-card">
      <div className="card-header"><h2 className="card-title">Rà soát dữ liệu đã lưu</h2>{report&&<StatusPill status={report.status==='completed'?'completed':'waiting'}/>}</div>
      <p className="row-sub">Chỉ đọc: không xóa, sửa, xuất dữ liệu hoặc cấp lại quyền. Kiểm tra liên kết DB trên toàn bộ nguồn.</p>
      <div className="filter-grid">
        <label className="field-group"><span className="field-label">Nguồn bản ghi</span><select className="select" disabled={busy} value={source} onChange={(event)=>setSource(event.target.value)}>
          <option value="all">Tất cả nguồn</option><option value="facebook">Facebook</option><option value="telegram">Telegram</option><option value="zalo">Zalo</option><option value="cafef">CafeF</option><option value="fireant">FireAnt</option><option value="24hmoney">24HMoney</option>
        </select></label>
        <label className="field-group"><span className="field-label">Giới hạn mỗi kho</span><select className="select" disabled={busy} value={maxRecords} onChange={(event)=>setMaxRecords(Number(event.target.value))}>
          <option value={1000}>1.000</option><option value={10000}>10.000</option><option value={100000}>100.000</option>
        </select></label>
      </div>
      <div className="action-row"><button className="btn btn-primary" type="button" disabled={busy} onClick={()=>{void run();}}>{busy?'Đang rà soát...':'Chạy audit chỉ đọc'}</button></div>
      {error&&<ErrorBanner code={error.code} message={error.message}/>}
      {report&&<>
        <p className="row-sub">Hoàn tất lúc {formatDateTime(report.completedAt)} • Đã quét {report.scannedCount} / {report.scannedCount+report.unscannedCount} bản ghi. {report.relatedUnscannedCount>0?'Còn '+report.relatedUnscannedCount+' liên kết chưa quét.':''}</p>
        <div className="kpi-grid">{Object.entries(report.classifications).map(([key,count])=><KpiCard key={key} label={labels[key]??key} value={count}/>)}</div>
        <p className="row-sub">Kết quả theo bằng chứng lưu trữ; không thay đổi trạng thái xác minh hoặc tính đủ điều kiện xuất.</p>
        {Object.entries(report.reasonCounts).length>0&&<details className="disclosure"><summary>Lý do phát hiện</summary><div className="disclosure-body">{Object.entries(report.reasonCounts).map(([reason,count])=><div key={reason} className="list-row"><span className="row-sub">{reason}</span><strong>{count}</strong></div>)}</div></details>}
        <p className="row-sub">Phát hiện {report.findingsCount} mục cần kiểm tra. {report.findingsTruncated?'Danh sách giới hạn ở '+report.findings.length+' mục; chọn nguồn hoặc thu hẹp phạm vi để rà soát thêm.':''}</p>
        <div className="row-list">{report.findings.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map((finding,index)=><div className="list-row" key={finding.store+finding.referenceId+index}>
          <div className="row-text"><span className="row-title">{labels[finding.store]??finding.store} • {labels[finding.classification]??finding.classification}</span><span className="row-sub" style={{overflowWrap:'anywhere'}}>{finding.referenceId}</span><span className="row-sub" style={{overflowWrap:'anywhere'}}>{finding.reasons.join(' · ')}</span></div>
        </div>)}</div>
        {report.findings.length>PAGE_SIZE&&<div className="action-row"><button className="btn btn-secondary" type="button" disabled={page===0} onClick={()=>setPage(p=>p-1)}>Trước</button><span className="row-sub">{page+1}/{Math.ceil(report.findings.length/PAGE_SIZE)}</span><button className="btn btn-secondary" type="button" disabled={(page+1)*PAGE_SIZE>=report.findings.length} onClick={()=>setPage(p=>p+1)}>Tiếp theo</button></div>}
      </>}
    </section>
  );
};
