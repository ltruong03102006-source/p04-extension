import { createStructuredError } from '@/core/errors';
import type {
  DataSink,
  DeliveryBatch,
  DeliveryContext,
  DeliveryResult,
} from '../contracts';
import {
  buildExportFilename,
  formatEventsAsJson,
  formatEventsAsJsonl,
  type ExportFormat,
} from '../formatter';

export const FILE_EXPORT_SINK_ID = 'file-export';

export interface DownloadExecutionResult {
  readonly downloadId: number | null;
  readonly filename: string;
  readonly state: 'complete' | 'interrupted' | 'in_progress' | 'cancelled';
  readonly errorMessage: string | null;
}

export interface FileDownloadPort {
  saveFile(input: {
    readonly filename: string;
    readonly content: string;
    readonly mimeType: string;
    readonly signal?: AbortSignal;
  }): Promise<DownloadExecutionResult>;
}

export interface FileExportSinkOptions {
  readonly downloader: FileDownloadPort;
  readonly format?: ExportFormat;
  readonly sinkId?: string;
}

export interface FileExportDeliveryMeta {
  readonly downloadId: number | null;
  readonly filename: string;
  readonly result: DeliveryResult;
}

export class FileExportSink implements DataSink {
  readonly id: string;
  private readonly downloader: FileDownloadPort;
  private format: ExportFormat;

  constructor(options: FileExportSinkOptions) {
    this.id = options.sinkId ?? FILE_EXPORT_SINK_ID;
    this.downloader = options.downloader;
    this.format = options.format ?? 'json';
  }

  setFormat(format: ExportFormat): void {
    this.format = format;
  }

  getFormat(): ExportFormat {
    return this.format;
  }

  async deliverWithMeta(
    batch: DeliveryBatch,
    format: ExportFormat = this.format,
    context?: DeliveryContext,
  ): Promise<FileExportDeliveryMeta> {
    const filename = buildExportFilename(
      'incremental',
      format,
      batch.createdAt,
      batch.batchId,
    );
    const content =
      format === 'jsonl'
        ? formatEventsAsJsonl(batch.events)
        : formatEventsAsJson(batch);
    const mimeType =
      format === 'jsonl'
        ? 'application/x-ndjson;charset=utf-8'
        : 'application/json;charset=utf-8';

    try {
      const outcome = await this.downloader.saveFile({
        filename,
        content,
        mimeType,
        ...(context?.signal !== undefined ? { signal: context.signal } : {}),
      });

      const eventIds = batch.events.map((event) => event.eventId);

      if (outcome.state === 'complete') {
        return {
          downloadId: outcome.downloadId,
          filename: outcome.filename,
          result: {
            sinkId: this.id,
            batchId: batch.batchId,
            status: 'delivered',
            acceptedEventIds: eventIds,
            rejectedEventIds: [],
            retryableFailures: [],
            nonRetryableFailures: [],
            error: null,
          },
        };
      }

      if (outcome.state === 'in_progress') {
        return {
          downloadId: outcome.downloadId,
          filename: outcome.filename,
          result: {
            sinkId: this.id,
            batchId: batch.batchId,
            status: 'processing',
            acceptedEventIds: [],
            rejectedEventIds: [],
            retryableFailures: [],
            nonRetryableFailures: [],
            error: null,
          },
        };
      }

      const isCancelled = outcome.state === 'cancelled';
      const error = createStructuredError({
        code: isCancelled ? 'DOWNLOAD_CANCELLED' : 'DOWNLOAD_FAILED',
        category: isCancelled ? 'CANCELLED' : 'DELIVERY_ERROR',
        message:
          outcome.errorMessage ??
          (isCancelled
            ? 'File download was cancelled.'
            : 'File download did not complete.'),
        retryable: !isCancelled,
      });

      return {
        downloadId: outcome.downloadId,
        filename: outcome.filename,
        result: {
          sinkId: this.id,
          batchId: batch.batchId,
          status: 'failed',
          acceptedEventIds: [],
          rejectedEventIds: eventIds,
          retryableFailures: error.retryable
            ? eventIds.map((eventId) => ({ eventId, error }))
            : [],
          nonRetryableFailures: error.retryable
            ? []
            : eventIds.map((eventId) => ({ eventId, error })),
          error,
        },
      };
    } catch (rawError) {
      const eventIds = batch.events.map((event) => event.eventId);
      const isAbort =
        rawError instanceof DOMException && rawError.name === 'AbortError';
      const error = createStructuredError({
        code: isAbort ? 'DOWNLOAD_CANCELLED' : 'DOWNLOAD_ERROR',
        category: isAbort ? 'CANCELLED' : 'DELIVERY_ERROR',
        message:
          rawError instanceof Error ? rawError.message : 'Download threw error.',
        retryable: !isAbort,
      });
      return {
        downloadId: null,
        filename,
        result: {
          sinkId: this.id,
          batchId: batch.batchId,
          status: 'failed',
          acceptedEventIds: [],
          rejectedEventIds: eventIds,
          retryableFailures: error.retryable
            ? eventIds.map((eventId) => ({ eventId, error }))
            : [],
          nonRetryableFailures: error.retryable
            ? []
            : eventIds.map((eventId) => ({ eventId, error })),
          error,
        },
      };
    }
  }

  async deliver(
    batch: DeliveryBatch,
    context?: DeliveryContext,
  ): Promise<DeliveryResult> {
    const outcome = await this.deliverWithMeta(batch, this.format, context);
    return outcome.result;
  }
}
