import { signHttpAuth } from './nip98';
import { loadSettings } from '../types';

export interface UploadResult {
  url: string;
  tags: string[][];
}

const DEFAULT_MEDIA_SERVER = 'https://nostr.build';

export function getMediaUploadServer(): string {
  return loadSettings().mediaUploadServer ?? DEFAULT_MEDIA_SERVER;
}

function parseUploadResponse(data: {
  url?: string;
  nip94_event?: { tags?: string[][] };
}): UploadResult {
  const tags = Array.isArray(data.nip94_event?.tags) ? data.nip94_event.tags : [];
  const urlTag = tags.find((t) => t[0] === 'url');
  const url = urlTag?.[1] ?? data.url;
  if (!url) throw new Error('No URL in upload response');
  return { url, tags };
}

async function uploadToEndpoint(endpoint: string, file: File): Promise<UploadResult> {
  const auth = await signHttpAuth(endpoint, 'POST');

  const formData = new FormData();
  formData.append('file', file);

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: auth },
    body: formData,
  });

  if (!res.ok) {
    if (res.status === 401) {
      throw new Error('Upload unauthorized — approve the auth request in your Nostr extension');
    }
    throw new Error(`HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    url?: string;
    nip94_event?: { tags?: string[][] };
  };
  return parseUploadResponse(data);
}

export async function uploadMediaFile(file: File): Promise<UploadResult> {
  const mediaServer = getMediaUploadServer().replace(/\/$/, '');

  let uploadUrl: string | null = null;
  try {
    const res = await fetch(`${mediaServer}/.well-known/nostr/nip96.json`);
    if (res.ok) {
      const data = (await res.json()) as { api_url?: string };
      uploadUrl = data.api_url ?? null;
    }
  } catch {
    // fall through to direct endpoints
  }

  const endpoints = uploadUrl
    ? [uploadUrl]
    : [
        `${mediaServer}/api/upload`,
        `${mediaServer}/upload`,
        `${mediaServer}/api/v2/upload`,
        `${mediaServer}/api/v1/upload`,
      ];

  let lastError: unknown;
  for (const endpoint of endpoints) {
    try {
      return await uploadToEndpoint(endpoint, file);
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Upload failed');
}

export function isUploadableMedia(file: File): boolean {
  if (file.type.startsWith('image/') || file.type.startsWith('video/') || file.type.startsWith('audio/')) {
    return true;
  }
  return /\.(gif|jpe?g|png|webp|avif|bmp|mp4|webm|mov|m4v|mp3|wav|m4a|aac|flac|opus|ogg|ogv|mkv)$/i.test(
    file.name,
  );
}

export function normalizePastedFile(file: File): File {
  if (file.name && file.name !== 'image.png' && file.name !== 'blob') return file;
  const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png';
  return new File([file], `paste-${Date.now()}.${ext}`, { type: file.type || 'image/png' });
}
