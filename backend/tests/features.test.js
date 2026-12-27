import 'dotenv/config';
// Ensure automated test suite never spends real Groq API quota
delete process.env.GROQ_API_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.OPENROUTER_API_KEY;
process.env.AI_AUTO_COMMENTARY = 'false';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db/prisma.js';
import { hashPassword } from '../src/utils/auth.js';
import {
  calculatePredictionPoints,
  runsToBucketEnum,
  settleOverPredictions,
} from '../src/services/predictionService.js';
import { resetChatRateLimits } from '../src/utils/rateLimit.js';

const runId = Date.now();
const testMatchId = `feat-match-${runId}`;
const fan1Email = `f1.${runId}@example.com`;
const fan2Email = `f2.${runId}@example.com`;
const fan3Email = `f3.${runId}@example.com`;
const adminEmail = `fadmin.${runId}@example.com`;
const app = createApp();

let fan1Token = '';
let fan2Token = '';
let fan3Token = '';
let adminToken = '';
let innings1Id = '';

before(async () => {
  await prisma.match.create({
    data: {
      id: testMatchId,
      title: 'Feature Test Match',
      teamA: 'Red XI',
      teamAShort: 'RED',
      teamB: 'Blue XI',
      teamBShort: 'BLU',
      oversPerInnings: 5,
      status: 'LIVE',
      currentCycleNumber: 1,
      currentInningsNumber: 1,
      lastBallSeq: 0,
    },
  });

  await prisma.player.createMany({
    data: [
      { matchId: testMatchId, name: 'Red Batter 1', team: 'RED', role: 'BATSMAN' },
      { matchId: testMatchId, name: 'Red Batter 2', team: 'RED', role: 'BATSMAN' },
      { matchId: testMatchId, name: 'Blue Bowler 1', team: 'BLU', role: 'BOWLER' },
      { matchId: testMatchId, name: 'Blue Bowler 2', team: 'BLU', role: 'BOWLER' },
    ],
  });

  const cycle = await prisma.matchCycle.create({
    data: { matchId: testMatchId, cycleNumber: 1, status: 'LIVE' },
  });

  const inn = await prisma.innings.create({
    data: {
      matchCycleId: cycle.id,
      inningsNumber: 1,
      battingTeam: 'RED',
      bowlingTeam: 'BLU',
      status: 'LIVE',
    },
  });
  innings1Id = inn.id;

  const s1 = await request(app).post('/api/auth/signup').send({
    name: 'Fan One',
    email: fan1Email,
    password: 'Password123!',
  });
  fan1Token = s1.body.token;

  const s2 = await request(app).post('/api/auth/signup').send({
    name: 'Fan Two',
    email: fan2Email,
    password: 'Password123!',
  });
  fan2Token = s2.body.token;

  const s3 = await request(app).post('/api/auth/signup').send({
    name: 'Fan Three',
    email: fan3Email,
    password: 'Password123!',
  });
  fan3Token = s3.body.token;

  await prisma.user.create({
    data: {
      name: 'Feature Admin',
      email: adminEmail,
      passwordHash: await hashPassword('AdminPassword123!'),
      role: 'ADMIN',
    },
  });
  const a = await request(app).post('/api/auth/login').send({
    email: adminEmail,
    password: 'AdminPassword123!',
  });
  adminToken = a.body.token;
});

after(async () => {
  await prisma.match.deleteMany({ where: { id: testMatchId } });
  await prisma.user.deleteMany({
    where: { email: { in: [fan1Email, fan2Email, fan3Email, adminEmail] } },
  });
  await prisma.$disconnect();
});

describe('Phases 7–11: Predictions, Leaderboard, Chat, Moderation & AI Q&A', () => {
  it('computes prediction buckets and points accurately (10 exact, 3 adjacent, 0 other)', () => {
    assert.equal(runsToBucketEnum(0), 'ZERO_TO_FIVE');
    assert.equal(runsToBucketEnum(5), 'ZERO_TO_FIVE');
    assert.equal(runsToBucketEnum(6), 'SIX_TO_TEN');
    assert.equal(runsToBucketEnum(10), 'SIX_TO_TEN');
    assert.equal(runsToBucketEnum(11), 'ELEVEN_PLUS');
    assert.equal(calculatePredictionPoints('SIX_TO_TEN', 'SIX_TO_TEN'), 10);
    assert.equal(calculatePredictionPoints('ZERO_TO_FIVE', 'SIX_TO_TEN'), 3);
    assert.equal(calculatePredictionPoints('ELEVEN_PLUS', 'SIX_TO_TEN'), 3);
    assert.equal(calculatePredictionPoints('ZERO_TO_FIVE', 'ELEVEN_PLUS'), 0);
  });

  it('handles prediction auth, validation, duplicates, locking on illegal delivery, settlement, and leaderboard', async () => {
    const unauth = await request(app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    assert.equal(unauth.status, 401);

    const invalidBucket = await request(app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: '100+' });
    assert.equal(invalidBucket.status, 400);

    // Valid predictions before over 1 starts
    const p1 = await request(app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    assert.equal(p1.status, 201);

    // Duplicate prediction rejected
    const dup = await request(app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    assert.equal(dup.status, 409);

    const p2 = await request(app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    assert.equal(p2.status, 201);

    const p3 = await request(app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${fan3Token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    assert.equal(p3.status, 201);

    // First delivery is a WIDE (illegal) -> must lock over 1 immediately!
    const wide = await request(app)
      .post(`/api/matches/${testMatchId}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ outcome: 'WIDE' });
    assert.equal(wide.status, 201);

    const late = await request(app)
      .post(`/api/matches/${testMatchId}/predictions`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    assert.equal(late.status, 409);

    // Complete over 1: WIDE (1) + FOUR (4) + five DOTs = 5 runs -> ZERO_TO_FIVE!
    for (const o of ['FOUR', 'DOT', 'DOT', 'DOT', 'DOT', 'DOT']) {
      await request(app)
        .post(`/api/matches/${testMatchId}/simulate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ outcome: o });
    }

    // Re-running settlement must be idempotent (0 newly settled)
    const doubleSettle = await settleOverPredictions({
      matchId: testMatchId,
      inningsId: innings1Id,
      over: 1,
    });
    assert.equal(doubleSettle, 0);

    const lb = await request(app).get(`/api/matches/${testMatchId}/leaderboard`);
    assert.equal(lb.status, 200);
    assert.equal(lb.body.leaderboard.length, 3);
    assert.equal(lb.body.leaderboard[0].name, 'Fan Two');
    assert.equal(lb.body.leaderboard[0].points, 10);
    assert.equal(lb.body.leaderboard[1].name, 'Fan One');
    assert.equal(lb.body.leaderboard[1].points, 3);
    assert.equal(lb.body.leaderboard[2].name, 'Fan Three');
    assert.equal(lb.body.leaderboard[2].points, 0);
  });

  it('enforces chat auth, abuse moderation (HTTP 422), and 5/10s rate limit (HTTP 429)', async () => {
    resetChatRateLimits();

    const unauth = await request(app)
      .post(`/api/matches/${testMatchId}/chat`)
      .send({ text: 'Hello!' });
    assert.equal(unauth.status, 401);

    // Abusive message -> 422
    const abuse = await request(app)
      .post(`/api/matches/${testMatchId}/chat`)
      .set('Authorization', `Bearer ${fan1Token}`)
      .send({ text: 'you are an idiot' });
    assert.equal(abuse.status, 422);

    // Note: abuse message still counts? No, rate limit checked BEFORE moderation!
    // Reset to test 5 allowed messages + 6th rejected with 429 cleanly
    resetChatRateLimits();
    for (let i = 1; i <= 5; i += 1) {
      const ok = await request(app)
        .post(`/api/matches/${testMatchId}/chat`)
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ text: `Great shot #${i}!` });
      assert.equal(ok.status, 201);
    }

    const sixth = await request(app)
      .post(`/api/matches/${testMatchId}/chat`)
      .set('Authorization', `Bearer ${fan1Token}`)
      .send({ text: 'Message 6 should be limited' });
    assert.equal(sixth.status, 429);
  });

  it('answers grounded Ask the Match questions and refuses unavailable info', async () => {
    const top = await request(app)
      .post(`/api/matches/${testMatchId}/ask`)
      .send({ question: 'Who is the top scorer?' });
    assert.equal(top.status, 200);
    assert.ok(top.body.answer.includes('4'));

    const weather = await request(app)
      .post(`/api/matches/${testMatchId}/ask`)
      .send({ question: 'What is the weather forecast at the stadium?' });
    assert.equal(weather.status, 200);
    assert.match(weather.body.answer, /cannot answer|not available/i);
  });
});
