import 'dotenv/config';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db/prisma.js';
import { authenticate, requireAdmin, requireFan } from '../src/middleware/auth.js';
import { getJwtSecret } from '../src/config/env.js';
import { hashPassword } from '../src/utils/auth.js';

const runId = Date.now();
const fanEmail = `fan.${runId}@example.com`;
const fanUppercaseEmail = `FAN.${runId}@EXAMPLE.COM`;
const roleSpoofEmail = `spoof.${runId}@example.com`;
const testAdminEmail = `test.admin.${runId}@example.com`;
const createdEmails = [fanEmail, roleSpoofEmail, testAdminEmail];

// Mount test-only protected routes on a dedicated wrapper app with the same auth middleware.
const middlewareApp = express();
middlewareApp.use(express.json());
middlewareApp.get('/fan-only', authenticate, requireFan, (req, res) => {
  res.status(200).json({ ok: true, role: req.user.role });
});
middlewareApp.get('/admin-only', authenticate, requireAdmin, (req, res) => {
  res.status(200).json({ ok: true, role: req.user.role });
});

const app = createApp();

after(async () => {
  await prisma.user.deleteMany({
    where: {
      email: { in: createdEmails },
    },
  });
  await prisma.$disconnect();
});

describe('Phase 3: Health, Auth, and Role-Based Authorization', () => {
  let fanToken = '';
  let fanUserId = '';

  it('GET /api/health returns {"status":"ok"}', async () => {
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
  });

  it('rejects invalid signup inputs (bad email, short password, short name)', async () => {
    const badEmail = await request(app).post('/api/auth/signup').send({
      name: 'Fan One',
      email: 'not-an-email',
      password: 'password123',
    });
    assert.equal(badEmail.status, 400);

    const shortPassword = await request(app).post('/api/auth/signup').send({
      name: 'Fan One',
      email: `badpass.${runId}@example.com`,
      password: '123',
    });
    assert.equal(shortPassword.status, 400);

    const shortName = await request(app).post('/api/auth/signup').send({
      name: 'A',
      email: `badname.${runId}@example.com`,
      password: 'password123',
    });
    assert.equal(shortName.status, 400);

    const tooLongPassword = await request(app).post('/api/auth/signup').send({
      name: 'Long Pass Fan',
      email: `longpass.${runId}@example.com`,
      password: 'a'.repeat(73),
    });
    assert.equal(tooLongPassword.status, 400);
  });

  it('signs up a new fan, hashes password, and excludes passwordHash', async () => {
    const rawPassword = 'StrongPassword123!';
    const res = await request(app).post('/api/auth/signup').send({
      name: 'Test Fan',
      email: `  ${fanEmail}  `,
      password: rawPassword,
    });

    assert.equal(res.status, 201);
    assert.ok(res.body.token);
    assert.equal(res.body.user.email, fanEmail);
    assert.equal(res.body.user.name, 'Test Fan');
    assert.equal(res.body.user.role, 'FAN');
    assert.equal('passwordHash' in res.body.user, false);

    fanToken = res.body.token;
    fanUserId = res.body.user.id;

    const dbUser = await prisma.user.findUnique({ where: { id: fanUserId } });
    assert.ok(dbUser);
    assert.notEqual(dbUser.passwordHash, rawPassword);
    assert.ok(dbUser.passwordHash.startsWith('$2'));
  });

  it('rejects duplicate email registration (case-insensitive)', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'Duplicate Fan',
      email: fanUppercaseEmail,
      password: 'AnotherPassword123!',
    });

    assert.equal(res.status, 409);
    assert.ok(res.body.error);
  });

  it('prevents public signup from creating an ADMIN user', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'Spoof Admin',
      email: roleSpoofEmail,
      password: 'StrongPassword123!',
      role: 'ADMIN',
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, 'FAN');
  });

  it('logs in an existing fan and excludes passwordHash', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: fanUppercaseEmail,
      password: 'StrongPassword123!',
    });

    assert.equal(res.status, 200);
    assert.ok(res.body.token);
    assert.equal(res.body.user.id, fanUserId);
    assert.equal(res.body.user.role, 'FAN');
    assert.equal('passwordHash' in res.body.user, false);
  });

  it('rejects incorrect password on login', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: fanEmail,
      password: 'WrongPassword!',
    });

    assert.equal(res.status, 401);
  });

  it('rejects missing, invalid, and expired JWT tokens', async () => {
    const missing = await request(app).get('/api/auth/me');
    assert.equal(missing.status, 401);

    const invalid = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not.a.valid.jwt');
    assert.equal(invalid.status, 401);

    const expiredToken = jwt.sign(
      { sub: fanUserId, email: fanEmail, role: 'FAN' },
      getJwtSecret(),
      { expiresIn: -10 }
    );
    const expired = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    assert.equal(expired.status, 401);
  });

  it('rejects FAN access to ADMIN routes (403) and allows ADMIN access (200)', async () => {
    const fanBlocked = await request(middlewareApp)
      .get('/admin-only')
      .set('Authorization', `Bearer ${fanToken}`);
    assert.equal(fanBlocked.status, 403);

    const fanAllowed = await request(middlewareApp)
      .get('/fan-only')
      .set('Authorization', `Bearer ${fanToken}`);
    assert.equal(fanAllowed.status, 200);

    // Create an isolated ADMIN user and log in
    const adminPassword = 'AdminSecretPassword123!';
    await prisma.user.create({
      data: {
        name: 'Test Admin',
        email: testAdminEmail,
        passwordHash: await hashPassword(adminPassword),
        role: 'ADMIN',
      },
    });

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: testAdminEmail,
      password: adminPassword,
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.body.user.role, 'ADMIN');

    const adminAllowed = await request(middlewareApp)
      .get('/admin-only')
      .set('Authorization', `Bearer ${adminLogin.body.token}`);
    assert.equal(adminAllowed.status, 200);
    assert.equal(adminAllowed.body.role, 'ADMIN');
  });

  it('preserves the seeded demo match untouched', async () => {
    const demoMatch = await prisma.match.findUnique({ where: { id: 'demo' } });
    assert.ok(demoMatch);
    assert.equal(demoMatch.id, 'demo');
  });
});
