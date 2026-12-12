import crypto from 'crypto';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { logger } from '../utils/logger';

/**
 * Product image storage on a private, S3-compatible Railway bucket.
 *
 * WHY IT IS SHAPED THIS WAY:
 *
 * - Railway buckets are PRIVATE. There is no public object URL, so images are
 *   served back through this app (see imageController) rather than linked
 *   directly. That is also what lets us control the content type we hand a
 *   browser, which matters below.
 *
 * - Keys are CONTENT-ADDRESSED: sha256 of the bytes plus an extension derived
 *   from the sniffed type. Three consequences, all wanted. Identical uploads
 *   deduplicate. The URL never changes for the same bytes, so it can be cached
 *   immutably forever. And the merchant never supplies any part of the key, so
 *   there is no path traversal and no overwriting somebody else's object with a
 *   crafted filename.
 *
 * - The type is decided by MAGIC BYTES, never by the client's Content-Type or
 *   file name. Serving user-uploaded content from our own origin means a file
 *   that is really HTML, served as HTML, would execute as same-origin script.
 *   So only JPEG, PNG, WebP and GIF are accepted, the stored content type comes
 *   from the sniff, and the serving path sends nosniff.
 *
 * - This is a direct server-side upload. Railway documents presigned POSTs for
 *   large or high-volume uploads, which avoids app bandwidth; product photos are
 *   small and this keeps validation entirely on our side. Presigned upload is
 *   the scale-up path, not a correction.
 */

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const KEY_PREFIX = 'products/';

type Sniffed = { ext: string; contentType: string };

/** Identify an image by its leading bytes. Returns null for anything else. */
export function sniffImage(buf: Buffer): Sniffed | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', contentType: 'image/png' };
  }
  // WebP: "RIFF" .... "WEBP"
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  // GIF: "GIF87a" / "GIF89a"
  const gif = buf.subarray(0, 6).toString('ascii');
  if (gif === 'GIF87a' || gif === 'GIF89a') {
    return { ext: 'gif', contentType: 'image/gif' };
  }
  return null;
}

function config() {
  const endpoint = process.env.IMAGES_S3_ENDPOINT;
  const bucket = process.env.IMAGES_S3_BUCKET;
  const accessKeyId = process.env.IMAGES_S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.IMAGES_S3_SECRET_ACCESS_KEY;
  const region = process.env.IMAGES_S3_REGION || 'auto';
  // A Railway variable reference that failed to resolve arrives as the literal
  // "${{...}}" string rather than as absent, so check the shape, not just presence.
  const unresolved = (v?: string) => !v || v.includes('${{');
  if (unresolved(endpoint) || unresolved(bucket) || unresolved(accessKeyId) || unresolved(secretAccessKey)) {
    return null;
  }
  return { endpoint: endpoint!, bucket: bucket!, accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey!, region };
}

export function imageStorageConfigured(): boolean {
  return config() !== null;
}

/**
 * Per-variable status for the boot log. Reports NAMES and a status only -- never a
 * value, so this is safe to log in production.
 *
 * The distinction matters for diagnosis:
 *   "unresolved reference" -> the variable still literally contains "${{...}}",
 *       so Railway stored the reference text but did not substitute it.
 *   "empty"                -> the reference resolved, but to nothing, which means
 *       the variable name after the dot does not exist on the bucket.
 *   "set"                  -> a real value arrived.
 */
export function describeImageStorageConfig(): Record<string, 'set' | 'empty' | 'unresolved reference'> {
  const names = [
    'IMAGES_S3_ENDPOINT',
    'IMAGES_S3_BUCKET',
    'IMAGES_S3_REGION',
    'IMAGES_S3_ACCESS_KEY_ID',
    'IMAGES_S3_SECRET_ACCESS_KEY',
  ];
  const out: Record<string, 'set' | 'empty' | 'unresolved reference'> = {};
  for (const n of names) {
    const v = process.env[n];
    out[n] = !v ? 'empty' : v.includes('${{') ? 'unresolved reference' : 'set';
  }
  return out;
}

let cached: S3Client | null = null;
function client(): { s3: S3Client; bucket: string } {
  const cfg = config();
  if (!cfg) {
    const err: any = new Error(
      'Image storage is not configured. IMAGES_S3_* variables are missing or unresolved.'
    );
    err.statusCode = 503;
    throw err;
  }
  if (!cached) {
    cached = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      // Railway buckets use virtual-hosted style per their docs.
      forcePathStyle: false,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  }
  return { s3: cached, bucket: cfg.bucket };
}

/** True when `key` is a key this service could have produced. */
export function isOwnedKey(key: string): boolean {
  return /^products\/[0-9a-f]{64}\.(jpg|png|webp|gif)$/.test(key);
}

/**
 * Store an image and return its key. Rejects anything that is not an image by
 * its own bytes, and anything over the size cap.
 */
export async function putProductImage(buf: Buffer): Promise<{ key: string; contentType: string; deduped: boolean }> {
  if (buf.length === 0) {
    const err: any = new Error('Empty upload.');
    err.statusCode = 400;
    throw err;
  }
  if (buf.length > MAX_IMAGE_BYTES) {
    const err: any = new Error(`Image is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
    err.statusCode = 413;
    throw err;
  }
  const sniff = sniffImage(buf);
  if (!sniff) {
    const err: any = new Error('That file is not a JPEG, PNG, WebP or GIF image.');
    err.statusCode = 415;
    throw err;
  }

  const { s3, bucket } = client();
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  const key = `${KEY_PREFIX}${hash}.${sniff.ext}`;

  // Identical bytes are already stored under the same key; skip the write.
  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return { key, contentType: sniff.contentType, deduped: true };
  } catch {
    /* not present; fall through and upload */
  }

  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: buf,
      // The sniffed type, never the client's claim.
      ContentType: sniff.contentType,
      CacheControl: 'public, max-age=31536000, immutable',
    })
  );
  logger.info('product image stored', { key, bytes: buf.length, contentType: sniff.contentType });
  return { key, contentType: sniff.contentType, deduped: false };
}

/** Fetch an image for serving. Returns null when the key does not exist. */
export async function getProductImage(
  key: string
): Promise<{ body: NodeJS.ReadableStream; contentType: string; contentLength?: number } | null> {
  const { s3, bucket } = client();
  try {
    const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!out.Body) return null;
    return {
      body: out.Body as unknown as NodeJS.ReadableStream,
      contentType: out.ContentType || 'application/octet-stream',
      contentLength: out.ContentLength,
    };
  } catch (err: any) {
    const code = err?.$metadata?.httpStatusCode;
    if (code === 404 || err?.name === 'NoSuchKey' || err?.name === 'NotFound') return null;
    throw err;
  }
}

/** The app-relative URL a stored key is served at. */
export function publicPathForKey(key: string): string {
  return `/api/images/${key}`;
}
