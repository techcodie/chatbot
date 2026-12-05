import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutBucketCorsCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { PassThrough, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

export interface StorageConfig {
  endpoint: string;
  /** Endpoint browsers use for presigned URLs; defaults to `endpoint`. */
  publicEndpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

export interface GetResult {
  body: Readable;
  contentLength: number | undefined;
  contentRange: string | undefined;
  contentType: string | undefined;
  contentEncoding: string | undefined;
}

export interface PartInfo {
  partNumber: number;
  etag: string;
  size: number;
}

/** The one small storage interface the rest of the code uses. */
export interface ObjectStore {
  readonly bucket: string;
  ensureBucket(): Promise<void>;
  ping(): Promise<boolean>;
  putStream(key: string, body: Readable, opts?: { contentType?: string; contentEncoding?: string }): Promise<void>;
  putBuffer(key: string, body: Buffer, opts?: { contentType?: string; contentEncoding?: string }): Promise<void>;
  get(key: string, range?: { start: number; end?: number }): Promise<GetResult>;
  head(key: string): Promise<{ size: number; contentType: string | undefined } | null>;
  delete(key: string): Promise<void>;
  /** Server-side copy (no bytes pass through us). `contentType` replaces the source's metadata. */
  copy(fromKey: string, toKey: string, opts?: { contentType?: string }): Promise<void>;
  list(prefix: string): AsyncGenerator<{ key: string; size: number; lastModified: Date | undefined }>;
  createMultipart(key: string, contentType: string): Promise<string>;
  /**
   * A URL a browser can PUT one part to, signed with the public endpoint. With `contentLength` the
   * size is part of the signature, so storage refuses a part of any other size.
   */
  presignPart(key: string, uploadId: string, partNumber: number, expiresInSec?: number, contentLength?: number): Promise<string>;
  listParts(key: string, uploadId: string): Promise<PartInfo[]>;
  completeMultipart(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  listMultipartUploads(prefix: string): Promise<{ key: string; uploadId: string; initiated: Date | undefined }[]>;
}

function isNotFound(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.name === 'NotFound' || e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404;
}

export function createS3Store(cfg: StorageConfig): ObjectStore {
  const client = new S3Client({
    endpoint: cfg.endpoint,
    region: cfg.region,
    forcePathStyle: cfg.forcePathStyle,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  // A second client signs URLs for browsers with the public endpoint.
  const signer =
    cfg.publicEndpoint && cfg.publicEndpoint !== cfg.endpoint
      ? new S3Client({
          endpoint: cfg.publicEndpoint,
          region: cfg.region,
          forcePathStyle: cfg.forcePathStyle,
          credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
          requestChecksumCalculation: 'WHEN_REQUIRED',
          responseChecksumValidation: 'WHEN_REQUIRED',
        })
      : client;
  const Bucket = cfg.bucket;

  return {
    bucket: Bucket,
    async ensureBucket() {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
      } catch (err) {
        if (!isNotFound(err) && (err as { name?: string }).name !== 'NoSuchBucket') {
          // Some servers answer 403/400 for a missing bucket; try to create anyway.
        }
        try {
          await client.send(new CreateBucketCommand({ Bucket }));
        } catch (e) {
          const name = (e as { name?: string }).name;
          if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw e;
        }
      }
      // Browsers upload parts straight to storage; allow them to read the ETag of each part.
      try {
        await client.send(
          new PutBucketCorsCommand({
            Bucket,
            CORSConfiguration: {
              CORSRules: [
                {
                  AllowedOrigins: ['*'],
                  AllowedMethods: ['PUT', 'GET', 'HEAD'],
                  AllowedHeaders: ['*'],
                  ExposeHeaders: ['ETag'],
                  MaxAgeSeconds: 3600,
                },
              ],
            },
          }),
        );
      } catch {
        // MinIO applies permissive CORS server-wide and may not implement bucket CORS; that is fine.
      }
    },
    async ping() {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
        return true;
      } catch {
        return false;
      }
    },
    async putStream(key, body, opts = {}) {
      const up = new Upload({
        client,
        params: { Bucket, Key: key, Body: body, ContentType: opts.contentType, ContentEncoding: opts.contentEncoding },
        queueSize: 2,
        partSize: 8 * 1024 * 1024,
      });
      await up.done();
    },
    async putBuffer(key, body, opts = {}) {
      const up = new Upload({
        client,
        params: { Bucket, Key: key, Body: body, ContentType: opts.contentType, ContentEncoding: opts.contentEncoding },
      });
      await up.done();
    },
    async get(key, range) {
      const res = await client.send(
        new GetObjectCommand({
          Bucket,
          Key: key,
          Range: range ? `bytes=${range.start}-${range.end ?? ''}` : undefined,
        }),
      );
      if (!res.Body) throw new Error('empty body');
      return {
        body: res.Body as Readable,
        contentLength: res.ContentLength,
        contentRange: res.ContentRange,
        contentType: res.ContentType,
        contentEncoding: res.ContentEncoding,
      };
    },
    async head(key) {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return { size: res.ContentLength ?? 0, contentType: res.ContentType };
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    async copy(fromKey, toKey, opts = {}) {
      await client.send(
        new CopyObjectCommand({
          Bucket,
          Key: toKey,
          CopySource: `${Bucket}/${encodeURIComponent(fromKey).replace(/%2F/g, '/')}`,
          ...(opts.contentType ? { MetadataDirective: 'REPLACE' as const, ContentType: opts.contentType } : {}),
        }),
      );
    },
    async *list(prefix) {
      let token: string | undefined;
      do {
        const res = await client.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }));
        for (const o of res.Contents ?? []) {
          if (o.Key) yield { key: o.Key, size: o.Size ?? 0, lastModified: o.LastModified };
        }
        token = res.IsTruncated ? res.NextContinuationToken : undefined;
      } while (token);
    },
    async createMultipart(key, contentType) {
      const res = await client.send(new CreateMultipartUploadCommand({ Bucket, Key: key, ContentType: contentType }));
      if (!res.UploadId) throw new Error('no upload id');
      return res.UploadId;
    },
    async presignPart(key, uploadId, partNumber, expiresInSec = 3600, contentLength) {
      return getSignedUrl(signer, new UploadPartCommand({ Bucket, Key: key, UploadId: uploadId, PartNumber: partNumber, ContentLength: contentLength }), {
        expiresIn: expiresInSec,
      });
    },
    async listParts(key, uploadId) {
      const out: PartInfo[] = [];
      let marker: string | undefined;
      do {
        const res = await client.send(new ListPartsCommand({ Bucket, Key: key, UploadId: uploadId, PartNumberMarker: marker }));
        for (const p of res.Parts ?? []) {
          if (p.PartNumber && p.ETag) out.push({ partNumber: p.PartNumber, etag: p.ETag, size: p.Size ?? 0 });
        }
        marker = res.IsTruncated ? res.NextPartNumberMarker : undefined;
      } while (marker);
      return out;
    },
    async completeMultipart(key, uploadId, parts) {
      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: parts.sort((a, b) => a.partNumber - b.partNumber).map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })) },
        }),
      );
    },
    async abortMultipart(key, uploadId) {
      try {
        await client.send(new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId }));
      } catch (err) {
        if (!isNotFound(err) && (err as { name?: string }).name !== 'NoSuchUpload') throw err;
      }
    },
    async listMultipartUploads(prefix) {
      const res = await client.send(new ListMultipartUploadsCommand({ Bucket, Prefix: prefix }));
      return (res.Uploads ?? []).flatMap((u) => (u.Key && u.UploadId ? [{ key: u.Key, uploadId: u.UploadId, initiated: u.Initiated }] : []));
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Content addressing

/** Formats whose originals are stored gzipped; PDF, DOCX and XLSX are already compressed. */
export const GZIP_KINDS = new Set(['txt', 'md', 'html', 'csv', 'url']);

/** Deletes every object under a prefix (a workspace's own keys, when its data is deleted). Returns how many. */
export async function deletePrefix(store: ObjectStore, prefix: string): Promise<number> {
  const keys: string[] = [];
  for await (const o of store.list(prefix)) keys.push(o.key);
  for (const k of keys) await store.delete(k);
  return keys.length;
}

export function originalKey(workspaceId: string | null, sha256hex: string): string {
  return workspaceId ? `ws/${workspaceId}/${sha256hex}` : `library/${sha256hex}`;
}

export function thumbKey(workspaceId: string | null, sha256hex: string): string {
  return workspaceId ? `thumbs/${workspaceId}/${sha256hex}.webp` : `thumbs/library/${sha256hex}.webp`;
}

/** Streams a local file into storage, gzipping text formats. Returns the bytes actually stored. */
export async function storeOriginalFromFile(
  store: ObjectStore,
  key: string,
  localPath: string,
  kind: string,
  mime: string,
): Promise<{ storedBytes: number; gzipped: boolean }> {
  const gzip = GZIP_KINDS.has(kind);
  let stored = 0;
  const counter = new PassThrough();
  counter.on('data', (c: Buffer) => {
    stored += c.length;
  });
  const src = createReadStream(localPath);
  if (gzip) {
    const gz = createGzip({ level: 9 });
    const done = store.putStream(key, counter, { contentType: mime, contentEncoding: 'gzip' });
    await pipeline(src, gz, counter);
    await done;
  } else {
    const done = store.putStream(key, counter, { contentType: mime });
    await pipeline(src, counter);
    await done;
  }
  return { storedBytes: stored, gzipped: gzip };
}

/** SHA-256 of a local file, streamed. */
export async function sha256File(path: string): Promise<Buffer> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), async function* (src: AsyncIterable<Buffer>) {
    for await (const chunk of src) h.update(chunk);
  });
  return h.digest();
}

/**
 * Streams an object into a local file and hashes it on the way (one pass, never all in memory).
 * Used when a browser uploaded the bytes straight to storage and we need their SHA-256 and type.
 */
export async function downloadWithSha256(store: ObjectStore, key: string, localPath: string): Promise<{ sha256: Buffer; bytes: number }> {
  const { body } = await store.get(key);
  const h = createHash('sha256');
  let bytes = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      h.update(chunk);
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  await pipeline(body, tap, createWriteStream(localPath));
  return { sha256: h.digest(), bytes };
}

/** Reads an object fully into memory. Only for small objects (thumbnails, tests). */
export async function readSmallObject(store: ObjectStore, key: string, maxBytes = 8 * 1024 * 1024): Promise<Buffer> {
  const { body } = await store.get(key);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of body as AsyncIterable<Buffer>) {
    total += c.length;
    if (total > maxBytes) throw new Error('object too large to read into memory');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export function storageConfigFromEnv(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  return {
    endpoint: env.S3_ENDPOINT ?? 'http://127.0.0.1:4811',
    publicEndpoint: env.S3_PUBLIC_ENDPOINT || env.S3_ENDPOINT || 'http://127.0.0.1:4811',
    region: env.S3_REGION ?? 'us-east-1',
    bucket: env.S3_BUCKET ?? 'sutra',
    accessKeyId: env.S3_ACCESS_KEY ?? '',
    secretAccessKey: env.S3_SECRET_KEY ?? '',
    forcePathStyle: (env.S3_FORCE_PATH_STYLE ?? 'true') !== 'false',
  };
}
