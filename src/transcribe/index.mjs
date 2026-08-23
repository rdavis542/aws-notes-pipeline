import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { TextractClient, DetectDocumentTextCommand } from '@aws-sdk/client-textract';
import { CloudFrontClient, CreateInvalidationCommand } from '@aws-sdk/client-cloudfront';

const s3 = new S3Client({});
const textract = new TextractClient({});
const cloudfront = new CloudFrontClient({});

const WEBSITE_BUCKET = process.env.WEBSITE_BUCKET;
const TRANSCRIPTS_PREFIX = process.env.TRANSCRIPTS_PREFIX || 'transcripts/';
const CLOUDFRONT_DISTRIBUTION_ID = process.env.CLOUDFRONT_DISTRIBUTION_ID;
const INDEX_KEY = `${TRANSCRIPTS_PREFIX}index.json`;

// Matches a leading "Subject: ..." (or "Subject - ...") line, however Textract
// happened to space/punctuate it. Notes are handwritten, so we keep this loose.
const SUBJECT_LINE = /^subject\s*[:\-]\s*(.+)$/i;

/**
 * S3 ObjectCreated handler. For each new raw photo: run Textract
 * DetectDocumentText, join the detected LINE blocks in reading order, pull a
 * "Subject: ..." line out of the first few lines if present, and write the
 * result as a .txt file into the website bucket under
 * transcripts/<subject-slug>/. Also appends an entry to transcripts/index.json
 * so the static index page has something to render without needing to list
 * the (private) bucket itself.
 */
export const handler = async (event) => {
  for (const record of event.Records ?? []) {
    const bucket = record.s3.bucket.name;
    const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
    await transcribeImage(bucket, key, record.eventTime);
  }
};

async function transcribeImage(bucket, key, eventTime) {
  const { Blocks } = await textract.send(
    new DetectDocumentTextCommand({
      Document: { S3Object: { Bucket: bucket, Name: key } },
    }),
  );

  const lines = (Blocks ?? []).filter((block) => block.BlockType === 'LINE').map((block) => block.Text);

  const { subject, bodyLines } = extractSubject(lines);
  const subjectSlug = slugify(subject);
  const text = bodyLines.join('\n');

  const baseName = key.split('/').pop().replace(/\.[^.]+$/, '');
  const transcriptKey = `${TRANSCRIPTS_PREFIX}${subjectSlug}/${baseName}.txt`;
  const timestamp = eventTime || new Date().toISOString();

  await s3.send(
    new PutObjectCommand({
      Bucket: WEBSITE_BUCKET,
      Key: transcriptKey,
      Body: text,
      ContentType: 'text/plain; charset=utf-8',
    }),
  );

  await appendToIndex({ subject, subjectSlug, timestamp, key: transcriptKey });

  if (CLOUDFRONT_DISTRIBUTION_ID) {
    await cloudfront.send(
      new CreateInvalidationCommand({
        DistributionId: CLOUDFRONT_DISTRIBUTION_ID,
        InvalidationBatch: {
          CallerReference: `${transcriptKey}-${Date.now()}`,
          Paths: { Quantity: 2, Items: [`/${transcriptKey}`, `/${INDEX_KEY}`] },
        },
      }),
    );
  }
}

// Looks for "Subject: ..." within the first few lines only, so it can't
// accidentally match something in the body of a longer note.
function extractSubject(lines) {
  const searchWindow = Math.min(lines.length, 3);
  for (let i = 0; i < searchWindow; i++) {
    const match = lines[i].match(SUBJECT_LINE);
    if (match) {
      const bodyLines = [...lines.slice(0, i), ...lines.slice(i + 1)];
      return { subject: match[1].trim(), bodyLines };
    }
  }
  return { subject: 'General', bodyLines: lines };
}

function slugify(subject) {
  const slug = subject
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'general';
}

// Read-modify-write against a single small JSON file. Fine at personal-note
// volume (uploads happen one at a time); would need a real datastore if this
// ever saw concurrent writers.
async function appendToIndex(entry) {
  const index = await readIndex();
  index.push(entry);

  await s3.send(
    new PutObjectCommand({
      Bucket: WEBSITE_BUCKET,
      Key: INDEX_KEY,
      Body: JSON.stringify(index, null, 2),
      ContentType: 'application/json',
      CacheControl: 'no-cache',
    }),
  );
}

async function readIndex() {
  try {
    const { Body } = await s3.send(new GetObjectCommand({ Bucket: WEBSITE_BUCKET, Key: INDEX_KEY }));
    const text = await Body.transformToString();
    return JSON.parse(text);
  } catch (err) {
    if (err.name === 'NoSuchKey') {
      return [];
    }
    throw err;
  }
}
