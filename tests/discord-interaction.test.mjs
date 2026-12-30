// Run with: node --test tests/*.test.mjs (install the Lambda's dependencies first)
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const lambdaDir = new URL('../src/discord-interaction/index.mjs', import.meta.url);
const require = createRequire(lambdaDir);
const nacl = require('tweetnacl');
const { LambdaClient } = require('@aws-sdk/client-lambda');

const OWNER = '100000000000000001';
const STRANGER = '100000000000000002';
const keys = nacl.sign.keyPair();

process.env.AWS_REGION = 'us-east-1';
process.env.DISCORD_PUBLIC_KEY = Buffer.from(keys.publicKey).toString('hex');
process.env.ALLOWED_DISCORD_USER_IDS = OWNER;

let invocations;
LambdaClient.prototype.send = async (command) => { invocations.push(command); };
beforeEach(() => { invocations = []; });

const { handler } = await import(lambdaDir);

async function send(interaction, secretKey = keys.secretKey) {
  const body = JSON.stringify(interaction);
  const timestamp = '1700000000';
  const signature = nacl.sign.detached(Buffer.from(timestamp + body), secretKey);
  const result = await handler({
    headers: {
      'x-signature-ed25519': Buffer.from(signature).toString('hex'),
      'x-signature-timestamp': timestamp,
    },
    body,
  });
  return { status: result.statusCode, body: result.statusCode === 200 ? JSON.parse(result.body) : null };
}

const note = (who) => ({
  type: 2,
  token: 't',
  data: { name: 'note', resolved: { attachments: { 1: { url: 'https://example.com/a.jpg', filename: 'a.jpg' } } } },
  ...who,
});

test('the owner can run /note in a server and in a direct message', async () => {
  for (const who of [{ member: { user: { id: OWNER } } }, { user: { id: OWNER } }]) {
    assert.equal((await send(note(who))).body.type, 5);
  }
  assert.equal(invocations.length, 2);
});

test('anyone else is refused before any work starts', async () => {
  for (const who of [{ member: { user: { id: STRANGER } } }, { user: { id: STRANGER } }, {}]) {
    const { body } = await send(note(who));
    assert.equal(body.type, 4);
    assert.match(body.data.content, /not allowed/);
  }
  assert.equal(invocations.length, 0);
});

test('an empty list refuses everyone', async () => {
  process.env.ALLOWED_DISCORD_USER_IDS = '';
  const closed = await import(`${lambdaDir}?empty`);
  process.env.ALLOWED_DISCORD_USER_IDS = OWNER;
  const body = JSON.stringify(note({ user: { id: OWNER } }));
  const signature = nacl.sign.detached(Buffer.from('1' + body), keys.secretKey);
  const result = await closed.handler({
    headers: { 'x-signature-ed25519': Buffer.from(signature).toString('hex'), 'x-signature-timestamp': '1' },
    body,
  });
  assert.equal(JSON.parse(result.body).type, 4);
  assert.equal(invocations.length, 0);
});

test("Discord's ping still works, and a bad signature is refused", async () => {
  assert.equal((await send({ type: 1 })).body.type, 1);
  assert.equal((await send(note({ user: { id: OWNER } }), nacl.sign.keyPair().secretKey)).status, 401);
  assert.equal(invocations.length, 0);
});
