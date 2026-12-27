import 'dotenv/config';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db/prisma.js';

const runId = Date.now();
const fanEmail = `pushfan.${runId}@example.com`;
const endpoint = `https://push.example.test/sub/${runId}`;
const app = createApp();

let token = '';

before(async () => {
  const res = await request(app).post('/api/auth/signup').send({
    name: 'Push Fan',
    email: fanEmail,
    password: 'Password123!',
  });
  token = res.body.token;
});

after(async () => {
  await prisma.pushSubscription.deleteMany({ where: { endpoint } });
  await prisma.user.deleteMany({ where: { email: fanEmail } });
  await prisma.$disconnect();
});

describe('Phase 17: Bonus 1 — Web Push Subscriptions', () => {
  it('returns the configured VAPID public key', async () => {
    const res = await request(app).get('/api/push/vapid-public-key');
    assert.equal(res.status, 200);
    assert.ok(typeof res.body.publicKey === 'string' && res.body.publicKey.length > 20);
  });

  it('requires auth for subscribe/unsubscribe and persists + removes subscriptions', async () => {
    const unauth = await request(app).post('/api/push/subscribe').send({});
    assert.equal(unauth.status, 401);

    const invalid = await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${token}`)
      .send({ subscription: { endpoint } });
    assert.equal(invalid.status, 400);

    const subRes = await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${token}`)
      .send({
        matchId: 'demo',
        subscription: {
          endpoint,
          keys: { p256dh: 'test-p256dh-key', auth: 'test-auth-secret' },
        },
      });
    assert.equal(subRes.status, 201);
    assert.equal(subRes.body.subscription.endpoint, endpoint);

    const unsubRes = await request(app)
      .post('/api/push/unsubscribe')
      .set('Authorization', `Bearer ${token}`)
      .send({ endpoint });
    assert.equal(unsubRes.status, 200);
    assert.equal(unsubRes.body.removed, 1);
  });
});
