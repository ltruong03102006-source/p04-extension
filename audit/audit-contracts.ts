import { z } from 'zod';
import { sourceIdSchema } from '@/core/contracts';
import { isoUtcTimestampSchema } from '@/core/validation';

export const AUDIT_MAX_RECORDS = 100_000;
export const AUDIT_MAX_FINDINGS = 1_000;
export const auditOptionsSchema = z.object({
  sourceId:sourceIdSchema.optional(),
  maxRecords:z.number().int().positive().max(AUDIT_MAX_RECORDS).optional(),
}).strict();
export const auditClassificationSchema = z.enum(['verified','needs-review','invalid','unauthorized']);
export const auditStoreSchema = z.enum(['records','identities','versions','checkpoints','outbox','deliveries','quarantine']);
const count=z.number().int().nonnegative();
const relatedCountsSchema=z.object({identities:count,versions:count,checkpoints:count,outbox:count,deliveries:count,quarantine:count}).strict();
export const auditFindingSchema=z.object({
  store:auditStoreSchema,
  referenceId:z.string(),
  recordId:z.string().nullable(),
  sourceId:z.string().nullable(),
  classification:auditClassificationSchema,
  reasons:z.array(z.string().min(1)).min(1),
}).strict();
export const auditReportSchema=z.object({
  auditRunId:z.string().min(1),status:z.enum(['completed','partial']),policyVersion:z.number().int().positive(),
  startedAt:isoUtcTimestampSchema,completedAt:isoUtcTimestampSchema,scanBoundary:z.string().nullable(),
  scannedCount:count,unscannedCount:count,
  classifications:z.object({verified:count,'needs-review':count,invalid:count,unauthorized:count}).strict(),
  reasonCounts:z.record(z.string(),count),
  relatedStoreCounts:relatedCountsSchema,
  relatedScannedCounts:relatedCountsSchema,
  relatedUnscannedCount:count,
  findingsCount:count,findingsTruncated:z.boolean(),findings:z.array(auditFindingSchema).max(AUDIT_MAX_FINDINGS),
}).strict();
export type AuditClassification=z.infer<typeof auditClassificationSchema>;
export type AuditFinding=z.infer<typeof auditFindingSchema>;
export type AuditReport=z.infer<typeof auditReportSchema>;
export type AuditOptions=z.infer<typeof auditOptionsSchema>;
