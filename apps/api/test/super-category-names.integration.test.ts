import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import { createTestHousehold, type TestHousehold } from './helpers/household';

const app = createApp();
let household: TestHousehold;

const send = (method: 'post' | 'put', path: string, body: object) =>
  request(app)[method](path).set('x-fairsplit-session', household.members[0].token).send(body);
const tryCreate = (name: string) => send('post', '/api/super-categories', { name });
async function create(name: string): Promise<{ id: string; name: string; slug: string }> {
  const response = await tryCreate(name);
  expect(response.status, name).toBe(201);
  return response.body;
}
const rename = (id: string, name: string) => send('put', `/api/super-categories/${id}`, { name });

describe('super category names', () => {
  beforeAll(async () => {
    household = await createTestHousehold('group-names');
  });
  afterEach(() => prisma.superCategory.deleteMany({ where: { householdId: household.id } }));
  afterAll(async () => {
    await household.remove();
    await prisma.$disconnect();
  });

  it('frees the old name when a group is renamed', async () => {
    const pets = await create('Pets');
    expect((await rename(pets.id, 'Animals')).status).toBe(200);
    await create('Pets');
  });

  it('refuses to rename a group onto the name of another', async () => {
    await create('Pets');
    const garden = await create('Garden');
    const response = await rename(garden.id, 'pets');

    expect(response.status).toBe(409);
    expect(response.body.error).toBe('Super category name already exists.');
  });

  it('allows changing only the case or the icon of a name', async () => {
    const pets = await create('Pets');
    expect((await rename(pets.id, 'PETS')).body.name).toBe('PETS');
    const response = await send('put', `/api/super-categories/${pets.id}`, {
      name: 'PETS',
      color: '#10b981',
    });
    expect(response.status).toBe(200);
  });

  it.each([
    ['Japanese', '食費', '交通費'],
    ['Cyrillic', 'Еда', 'Дом'],
    ['emoji', '🐶', '🏠'],
  ])(
    'tells names in %s apart and still refuses a real duplicate',
    async (_label, first, second) => {
      await create(first);
      await create(second);
      expect((await tryCreate(first)).status).toBe(409);
    },
  );

  it('allows the name of an archived group again', async () => {
    const pets = await create('Pets');
    expect(
      (await send('post', `/api/super-categories/${pets.id}/archive`, {})).status,
    ).toBeLessThan(300);
    const replacement = await create('Pets');
    expect(replacement.slug).toBe('pets');

    const garden = await create('Garden');
    await send('post', `/api/super-categories/${replacement.id}/archive`, {});
    expect((await rename(garden.id, 'Pets')).status).toBe(200);
  });

  it('goes by the name of a group whose slug was left behind by an earlier rename', async () => {
    await prisma.superCategory.create({
      data: { name: 'Animals', slug: 'pets', householdId: household.id },
    });

    await create('Pets');
    expect((await tryCreate('Animals')).status).toBe(409);
  });
});
