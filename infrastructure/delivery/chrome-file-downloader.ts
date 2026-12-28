import { browser } from 'wxt/browser';
import type {
  DownloadExecutionResult,
  FileDownloadPort,
} from '@/delivery/sinks';

const encodeUtf8ToBase64 = (content: string): string => {
  const bytes = new TextEncoder().encode(content);
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
};

export class ChromeFileDownloader implements FileDownloadPort {
  async saveFile(input: {
    readonly filename: string;
    readonly content: string;
    readonly mimeType: string;
    readonly signal?: AbortSignal;
  }): Promise<DownloadExecutionResult> {
    if (input.signal?.aborted) {
      return {
        downloadId: null,
        filename: input.filename,
        state: 'cancelled',
        errorMessage: 'Export cancelled before download started.',
      };
    }

    const base64 = encodeUtf8ToBase64(input.content);
    const dataUrl = `data:${input.mimeType};base64,${base64}`;

    const downloadId = await browser.downloads.download({
      url: dataUrl,
      filename: input.filename,
      saveAs: false,
      conflictAction: 'uniquify',
    });

    const matches = await browser.downloads.search({ id: downloadId });
    const current = matches[0];
    if (!current) {
      return {
        downloadId,
        filename: input.filename,
        state: 'in_progress',
        errorMessage: null,
      };
    }

    if (current.state === 'complete') {
      return {
        downloadId,
        filename: current.filename || input.filename,
        state: 'complete',
        errorMessage: null,
      };
    }

    if (current.state === 'interrupted') {
      return {
        downloadId,
        filename: current.filename || input.filename,
        state: 'interrupted',
        errorMessage: current.error ?? 'Download interrupted.',
      };
    }

    return {
      downloadId,
      filename: current.filename || input.filename,
      state: 'in_progress',
      errorMessage: null,
    };
  }
}
