import 'dotenv/config';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db/prisma.js';
import { hashPassword } from '../src/utils/auth.js';
import {
  calculateRequiredRunRate,
  calculateRunRate,
  computeInningsStats,
  formatOvers,
} from '../src/services/cricketEngine.js';

const runId = Date.now();
const testMatchId = `test-match-${runId}`;
const fanEmail = `m2fan.${runId}@example.com`;
const adminEmail = `m2admin.${runId}@example.com`;
const app = createApp();

let fanToken = '';
let adminToken = '';

before(async () => {
  // Create isolated test match with 1 over per innings (6 legal balls) for fast cycle testing
  await prisma.match.create({
    data: {
      id: testMatchId,
      title: 'Test XI vs Demo XI',
      teamA: 'Test Team A',
      teamAShort: 'TTA',
      teamB: 'Test Team B',
      teamBShort: 'TTB',
      oversPerInnings: 1,
      status: 'LIVE',
      currentCycleNumber: 1,
      currentInningsNumber: 1,
      lastBallSeq: 0,
    },
  });

  await prisma.player.createMany({
    data: [
      { matchId: testMatchId, name: 'A Batter 1', team: 'TTA', role: 'BATSMAN' },
      { matchId: testMatchId, name: 'A Batter 2', team: 'TTA', role: 'BATSMAN' },
      { matchId: testMatchId, name: 'A Bowler 1', team: 'TTA', role: 'BOWLER' },
      { matchId: testMatchId, name: 'A Bowler 2', team: 'TTA', role: 'BOWLER' },
      { matchId: testMatchId, name: 'B Batter 1', team: 'TTB', role: 'BATSMAN' },
      { matchId: testMatchId, name: 'B Batter 2', team: 'TTB', role: 'BATSMAN' },
      { matchId: testMatchId, name: 'B Bowler 1', team: 'TTB', role: 'BOWLER' },
      { matchId: testMatchId, name: 'B Bowler 2', team: 'TTB', role: 'BOWLER' },
    ],
  });

  const cycle = await prisma.matchCycle.create({
    data: { matchId: testMatchId, cycleNumber: 1, status: 'LIVE' },
  });

  await prisma.innings.create({
    data: {
      matchCycleId: cycle.id,
      inningsNumber: 1,
      battingTeam: 'TTA',
      bowlingTeam: 'TTB',
      status: 'LIVE',
    },
  });

  const fanRes = await request(app).post('/api/auth/signup').send({
    name: 'M2 Fan',
    email: fanEmail,
    password: 'Password123!',
  });
  fanToken = fanRes.body.token;

  await prisma.user.create({
    data: {
      name: 'M2 Admin',
      email: adminEmail,
      passwordHash: await hashPassword('AdminPassword123!'),
      role: 'ADMIN',
    },
  });

  const adminRes = await request(app).post('/api/auth/login').send({
    email: adminEmail,
    password: 'AdminPassword123!',
  });
  adminToken = adminRes.body.token;
});

after(async () => {
  await prisma.match.deleteMany({ where: { id: testMatchId } });
  await prisma.user.deleteMany({ where: { email: { in: [fanEmail, adminEmail] } } });
  await prisma.$disconnect();
});

describe('Phase 4: Cricket Scoring Engine and Simulator (M2)', () => {
  it('computes overs, run rate, and required run rate accurately', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(7), '1.1');
    assert.equal(formatOvers(12), '2.0');
    assert.equal(calculateRunRate(36, 24), 9);
    assert.equal(calculateRequiredRunRate(50, 20, 30, 10), 6);
  });

  it('excludes RUN_OUT from bowler wickets and handles WIDE/NO_BALL stats accurately', () => {
    const players = new Map([
      ['bat1', { id: 'bat1', name: 'Batter One' }],
      ['bowl1', { id: 'bowl1', name: 'Bowler One' }],
    ]);
    const stats = computeInningsStats(
      [
        { batsmanId: 'bat1', bowlerId: 'bowl1', runs: 0, extras: 1, extraType: 'WIDE', isLegal: false, isWicket: false },
        { batsmanId: 'bat1', bowlerId: 'bowl1', runs: 4, extras: 1, extraType: 'NO_BALL', isLegal: false, isWicket: false },
        { batsmanId: 'bat1', bowlerId: 'bowl1', runs: 0, extras: 0, extraType: 'NONE', isLegal: true, isWicket: true, wicketType: 'RUN_OUT' },
        { batsmanId: 'bat1', bowlerId: 'bowl1', runs: 0, extras: 0, extraType: 'NONE', isLegal: true, isWicket: true, wicketType: 'BOWLED' },
      ],
      players
    );

    assert.equal(stats.batting[0].runs, 4);
    assert.equal(stats.batting[0].ballsFaced, 3); // WIDE excluded; NO_BALL + 2 legal counted
    assert.equal(stats.bowling[0].legalBalls, 2);
    assert.equal(stats.bowling[0].runsConceded, 6); // 1 wide + 5 no-ball
    assert.equal(stats.bowling[0].wickets, 1); // Only BOWLED, NOT RUN_OUT
  });

  it('GET /api/matches returns matches including demo and test match', async () => {
    const res = await request(app).get('/api/matches');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.matches));
    assert.ok(res.body.matches.some((m) => m.id === 'demo'));
    assert.ok(res.body.matches.some((m) => m.id === testMatchId));
  });

  it('enforces ADMIN-only authorization on POST /api/matches/:id/simulate', async () => {
    const unauth = await request(app).post(`/api/matches/${testMatchId}/simulate`);
    assert.equal(unauth.status, 401);

    const fanAttempt = await request(app)
      .post(`/api/matches/${testMatchId}/simulate`)
      .set('Authorization', `Bearer ${fanToken}`);
    assert.equal(fanAttempt.status, 403);
  });

  it('simulates legal/illegal balls, transitions innings, completes chase, loops cycle, and preserves monotonic seq', async () => {
    // 1. Wide (illegal): 1 run, 0.0 overs
    const b1 = await request(app)
      .post(`/api/matches/${testMatchId}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ outcome: 'WIDE' });
    assert.equal(b1.status, 201);
    assert.equal(b1.body.ball.seq, 1);
    assert.equal(b1.body.ball.isLegal, false);
    assert.equal(b1.body.match.currentInnings.runs, 1);
    assert.equal(b1.body.match.currentInnings.overs, '0.0');

    // 2-7. Six legal deliveries in Innings 1 (FOUR + five DOTs = 5 total runs, 1.0 overs -> Innings 1 ends)
    const outcomes = ['FOUR', 'DOT', 'DOT', 'DOT', 'DOT', 'DOT'];
    let lastRes = null;
    for (const outcome of outcomes) {
      lastRes = await request(app)
        .post(`/api/matches/${testMatchId}/simulate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ outcome });
      assert.equal(lastRes.status, 201);
    }

    assert.equal(lastRes.body.ball.seq, 7);
    assert.equal(lastRes.body.match.currentInningsNumber, 2);
    assert.equal(lastRes.body.match.target, 6);
    assert.equal(lastRes.body.match.currentInnings.battingTeam, 'TTB');

    // 8. Innings 2 chase: SIX on first legal ball -> target 6 reached -> TTB wins -> loops to Cycle 2!
    const chaseRes = await request(app)
      .post(`/api/matches/${testMatchId}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ outcome: 'SIX' });
    assert.equal(chaseRes.status, 201);
    assert.equal(chaseRes.body.ball.seq, 8);
    assert.equal(chaseRes.body.match.currentCycleNumber, 2);
    assert.equal(chaseRes.body.match.currentInningsNumber, 1);
    assert.equal(chaseRes.body.match.lastCompletedCycleResult, 'TTB');
    assert.equal(chaseRes.body.match.lastBallSeq, 8);

    // 9. Verify GET /api/matches/:id/balls?since=5 returns seq 6, 7, 8 in ascending order
    const replayRes = await request(app).get(
      `/api/matches/${testMatchId}/balls?since=5`
    );
    assert.equal(replayRes.status, 200);
    assert.deepEqual(
      replayRes.body.balls.map((b) => b.seq),
      [6, 7, 8]
    );
  });
});
