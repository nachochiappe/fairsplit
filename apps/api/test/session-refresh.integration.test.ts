import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import { issueSessionToken, verifySessionToken } from '../src/lib/session';

const app = createApp();
const secret = process.env.FAIRSPLIT_SESSION_SECRET!;
const suffix = Date.now().toString(36);
let householdId = '';
const userIds: string[] = [];

async function createPendingUser(label: string) {
  const user = await prisma.user.create({
    data: { name: `${label} ${suffix}`, householdId: null, onboardingHouseholdDecisionAt: null },
  });
  userIds.push(user.id);
  return { id: user.id, token: issueSessionToken(user, secret) };
}

const completeSetup = (id: string) =>
  prisma.user.update({
    where: { id },
    data: { householdId, onboardingHouseholdDecisionAt: new Date() },
  });

const refresh = (token: string) =>
  request(app).post('/api/auth/session/refresh').set('x-fairsplit-session', token).send({});

describe('POST /api/auth/session/refresh', () => {
  beforeAll(async () => {
    householdId = (await prisma.household.create({ data: { name: `Refresh ${suffix}` } })).id;
  });

  afterAll(async () => {
    await prisma.revokedSession.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.household.delete({ where: { id: householdId } });
    await prisma.$disconnect();
  });

  it('updates a session issued before setup was completed on another device', async () => {
    const user = await createPendingUser('other-device');
    // The first request caches the user as still pending.
    expect((await refresh(user.token)).body).toEqual({ needsHouseholdSetup: true });
    await completeSetup(user.id);

    const response = await refresh(user.token);

    expect(response.status).toBe(200);
    expect(response.body.needsHouseholdSetup).toBe(false);
    const before = verifySessionToken(user.token, secret)!;
    const after = verifySessionToken(response.body.sessionToken, secret)!;
    expect(before.needsHouseholdSetup).toBe(true);
    // Same session, same end: a refresh must not outlive a logout or the expiry.
    expect(after).toEqual({ ...before, needsHouseholdSetup: false });

    const logout = await request(app)
      .post('/api/auth/logout')
      .set('x-fairsplit-session', response.body.sessionToken)
      .send({});
    expect(logout.status).toBeLessThan(300);
    expect((await refresh(user.token)).status).toBe(401);
  });

  it('gives no token to a user who has yet to choose a household', async () => {
    const user = await createPendingUser('pending');
    const response = await refresh(user.token);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ needsHouseholdSetup: true });
  });

  it('refuses a revoked session', async () => {
    const user = await createPendingUser('revoked');
    await completeSetup(user.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { sessionRevokedAt: new Date(Date.now() + 1000) },
    });

    expect((await refresh(user.token)).status).toBe(401);
  });

  it('refuses a request without a session', async () => {
    expect((await request(app).post('/api/auth/session/refresh').send({})).status).toBe(401);
  });
});
