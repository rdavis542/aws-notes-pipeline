import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { CloudFrontClient, CreateInvalidationCommand } from '@aws-sdk/client-cloudfront';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { timingSafeEqual } from 'node:crypto';

const s3 = new S3Client({});
const cloudfront = new CloudFrontClient({});
const ssm = new SSMClient({});

const WEBSITE_BUCKET = process.env.WEBSITE_BUCKET;
const TRANSCRIPTS_PREFIX = process.env.TRANSCRIPTS_PREFIX || 'transcripts/';
const CLOUDFRONT_DISTRIBUTION_ID = process.env.CLOUDFRONT_DISTRIBUTION_ID;
const ADMIN_TOKEN_PARAMETER = process.env.ADMIN_TOKEN_PARAMETER;
// Re-read the token this often so a rotated one takes effect on warm instances.
const TOKEN_CACHE_MS = 60_000;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || 'https://rdconsult.ing';
const INDEX_KEY = `${TRANSCRIPTS_PREFIX}index.json`;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Headers': 'authorization,content-type',
  'Access-Control-Allow-Methods': 'GET,PUT,DELETE,OPTIONS',
};

export const handler = async (event) => {
  const method = event.requestContext?.http?.method;
  if (method === 'OPTIONS') {
    return response(204, '');
  }

  try {
    if (!(await isAuthorized(event))) {
      return response(401, { error: 'Unauthorized' });
    }

    const key = event.pathParameters?.key ? decodeURIComponent(event.pathParameters.key) : null;
    const slug = event.pathParameters?.slug ? decodeURIComponent(event.pathParameters.slug) : null;

    if (method === 'GET' && !key) {
      return response(200, await readIndex());
    }
    if (method === 'GET' && key) {
      return response(200, await readNote(key));
    }
    if (method === 'PUT' && key) {
      const body = JSON.parse(event.body || '{}');
      return response(200, await editNote(key, body));
    }
    if (method === 'DELETE' && key) {
      return response(200, await deleteNote(key));
    }
    if (method === 'DELETE' && slug) {
      return response(200, await deleteSubject(slug));
    }
    return response(404, { error: 'Not found' });
  } catch (err) {
    console.error(err);
    if (err.statusCode) {
      return response(err.statusCode, { error: err.message });
    }
    return response(500, { error: 'Internal error' });
  }
};

let cachedToken;
let cachedTokenExpiry = 0;

async function getAdminToken() {
  if (Date.now() >= cachedTokenExpiry) {
    const { Parameter } = await ssm.send(
      new GetParameterCommand({ Name: ADMIN_TOKEN_PARAMETER, WithDecryption: true }),
    );
    cachedToken = Parameter.Value;
    cachedTokenExpiry = Date.now() + TOKEN_CACHE_MS;
  }
  return cachedToken;
}

async function isAuthorized(event) {
  const header = event.headers?.authorization || event.headers?.Authorization || '';
  const match = header.match(/^Bearer (.+)$/);
  if (!match) return false;

  const adminToken = await getAdminToken();
  if (!adminToken) return false;

  const provided = Buffer.from(match[1]);
  const expected = Buffer.from(adminToken);
  // timingSafeEqual throws on length mismatch, so bail out first rather than
  // letting a length difference leak timing information anyway.
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

function response(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

async function readIndex() {
  try {
    const { Body } = await s3.send(new GetObjectCommand({ Bucket: WEBSITE_BUCKET, Key: INDEX_KEY }));
    return JSON.parse(await Body.transformToString());
  } catch (err) {
    if (err.name === 'NoSuchKey') return [];
    throw err;
  }
}

async function readNote(key) {
  const entry = (await readIndex()).find((e) => e.key === key);
  if (!entry) {
    const err = new Error('Note not found');
    err.statusCode = 404;
    throw err;
  }

  const { Body } = await s3.send(new GetObjectCommand({ Bucket: WEBSITE_BUCKET, Key: key }));
  const text = await Body.transformToString();
  return { subject: entry.subject, key: entry.key, text };
}

async function editNote(key, { subject, text }) {
  const index = await readIndex();
  const idx = index.findIndex((e) => e.key === key);
  if (idx === -1) {
    const err = new Error('Note not found');
    err.statusCode = 404;
    throw err;
  }

  const entry = index[idx];
  const subjectChanged = typeof subject === 'string' && subject.trim() && subject.trim() !== entry.subject;
  const textChanged = typeof text === 'string';

  const currentBody = textChanged
    ? text
    : await s3
        .send(new GetObjectCommand({ Bucket: WEBSITE_BUCKET, Key: key }))
        .then((r) => r.Body.transformToString());

  const invalidatePaths = new Set();
  let finalKey = key;

  if (subjectChanged) {
    const newSlug = slugify(subject.trim());
    const baseName = key.split('/').pop();
    finalKey = `${TRANSCRIPTS_PREFIX}${newSlug}/${baseName}`;

    await s3.send(
      new PutObjectCommand({
        Bucket: WEBSITE_BUCKET,
        Key: finalKey,
        Body: currentBody,
        ContentType: 'text/plain; charset=utf-8',
      }),
    );
    if (finalKey !== key) {
      await s3.send(new DeleteObjectCommand({ Bucket: WEBSITE_BUCKET, Key: key }));
    }

    entry.subject = subject.trim();
    entry.subjectSlug = newSlug;
    entry.key = finalKey;
    invalidatePaths.add(`/${key}`);
    invalidatePaths.add(`/${finalKey}`);
  } else if (textChanged) {
    await s3.send(
      new PutObjectCommand({
        Bucket: WEBSITE_BUCKET,
        Key: key,
        Body: text,
        ContentType: 'text/plain; charset=utf-8',
      }),
    );
    invalidatePaths.add(`/${key}`);
  }

  if (invalidatePaths.size === 0) {
    return { subject: entry.subject, key: entry.key, text: currentBody };
  }

  index[idx] = entry;
  await writeIndexAndInvalidate(index, invalidatePaths, entry.key);

  return { subject: entry.subject, key: entry.key, text: currentBody };
}

async function deleteNote(key) {
  const index = await readIndex();
  const idx = index.findIndex((e) => e.key === key);
  if (idx === -1) {
    const err = new Error('Note not found');
    err.statusCode = 404;
    throw err;
  }

  await s3.send(new DeleteObjectCommand({ Bucket: WEBSITE_BUCKET, Key: key }));
  index.splice(idx, 1);

  const invalidatePaths = new Set([`/${key}`]);
  await writeIndexAndInvalidate(index, invalidatePaths, key);

  return { deleted: key };
}

async function deleteSubject(slug) {
  const index = await readIndex();
  const matching = index.filter((e) => e.subjectSlug === slug);
  if (matching.length === 0) {
    const err = new Error('Subject not found');
    err.statusCode = 404;
    throw err;
  }

  await Promise.all(matching.map((e) => s3.send(new DeleteObjectCommand({ Bucket: WEBSITE_BUCKET, Key: e.key }))));
  const remaining = index.filter((e) => e.subjectSlug !== slug);

  const invalidatePaths = new Set([`/${TRANSCRIPTS_PREFIX}${slug}/*`]);
  await writeIndexAndInvalidate(remaining, invalidatePaths, slug);

  return { deleted: matching.map((e) => e.key) };
}

async function writeIndexAndInvalidate(index, invalidatePaths, callerReferenceSeed) {
  await s3.send(
    new PutObjectCommand({
      Bucket: WEBSITE_BUCKET,
      Key: INDEX_KEY,
      Body: JSON.stringify(index, null, 2),
      ContentType: 'application/json',
      CacheControl: 'no-cache',
    }),
  );
  invalidatePaths.add(`/${INDEX_KEY}`);

  if (CLOUDFRONT_DISTRIBUTION_ID) {
    const items = [...invalidatePaths];
    await cloudfront.send(
      new CreateInvalidationCommand({
        DistributionId: CLOUDFRONT_DISTRIBUTION_ID,
        InvalidationBatch: {
          CallerReference: `${callerReferenceSeed}-${Date.now()}`,
          Paths: { Quantity: items.length, Items: items },
        },
      }),
    );
  }
}

function slugify(subject) {
  const slug = subject
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'general';
}
