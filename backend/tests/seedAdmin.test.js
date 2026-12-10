const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/User.model');
const { ROLES } = require('../constants/rbac.constant');
const {
  seedAdmin,
  getAdminEmail,
  DEFAULT_ADMIN_EMAIL
} = require('../scripts/seed-admin');

const mockFindOne = (t, result) => t.mock.method(User, 'findOne', () => ({
  select: () => ({
    lean: async () => result
  })
}));

test('seedAdmin creates super_admin when missing and password is provided', async (t) => {
  const prevEmail = process.env.ADMIN_SEED_EMAIL;
  delete process.env.ADMIN_SEED_EMAIL;
  t.after(() => {
    if (prevEmail === undefined) delete process.env.ADMIN_SEED_EMAIL;
    else process.env.ADMIN_SEED_EMAIL = prevEmail;
  });

  const findOne = mockFindOne(t, null);
  const init = t.mock.method(User, 'init', async () => {});
  const create = t.mock.method(User, 'create', async (doc) => doc);
  const updateOne = t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));

  const result = await seedAdmin('  SecretPass!123  ');

  assert.deepEqual(result, { action: 'created', email: DEFAULT_ADMIN_EMAIL });
  assert.equal(findOne.mock.callCount(), 1);
  assert.deepEqual(findOne.mock.calls[0].arguments, [{ email: DEFAULT_ADMIN_EMAIL }]);
  assert.equal(init.mock.callCount(), 1);
  assert.equal(create.mock.callCount(), 1);
  assert.deepEqual(create.mock.calls[0].arguments[0], {
    fullName: 'RentalHub Super Admin',
    email: DEFAULT_ADMIN_EMAIL,
    password: 'SecretPass!123',
    role: ROLES.SUPER_ADMIN
  });
  assert.equal(updateOne.mock.callCount(), 0);
});

test('seedAdmin skips cleanly without throwing when missing, no password, and skipIfMissingPassword is true', async (t) => {
  const prevEmail = process.env.ADMIN_SEED_EMAIL;
  delete process.env.ADMIN_SEED_EMAIL;
  t.after(() => {
    if (prevEmail === undefined) delete process.env.ADMIN_SEED_EMAIL;
    else process.env.ADMIN_SEED_EMAIL = prevEmail;
  });

  mockFindOne(t, null);
  const init = t.mock.method(User, 'init', async () => {});
  const create = t.mock.method(User, 'create', async (doc) => doc);

  const resultUndefined = await seedAdmin(undefined, { skipIfMissingPassword: true });
  const resultWhitespace = await seedAdmin('   ', { skipIfMissingPassword: true });

  assert.deepEqual(resultUndefined, { action: 'skipped', email: DEFAULT_ADMIN_EMAIL });
  assert.deepEqual(resultWhitespace, { action: 'skipped', email: DEFAULT_ADMIN_EMAIL });
  assert.equal(init.mock.callCount(), 0);
  assert.equal(create.mock.callCount(), 0);
});

test('seedAdmin throws when missing, no password, and skipIfMissingPassword is false', async (t) => {
  mockFindOne(t, null);
  const create = t.mock.method(User, 'create', async (doc) => doc);

  await assert.rejects(
    () => seedAdmin('', { skipIfMissingPassword: false }),
    /ADMIN_SEED_PASSWORD/
  );
  await assert.rejects(
    () => seedAdmin(undefined),
    /ADMIN_SEED_PASSWORD/
  );
  assert.equal(create.mock.callCount(), 0);
});

test('seedAdmin upgrades existing admin to super_admin without requiring password', async (t) => {
  const prevEmail = process.env.ADMIN_SEED_EMAIL;
  delete process.env.ADMIN_SEED_EMAIL;
  t.after(() => {
    if (prevEmail === undefined) delete process.env.ADMIN_SEED_EMAIL;
    else process.env.ADMIN_SEED_EMAIL = prevEmail;
  });

  mockFindOne(t, { _id: 'existing-admin-id', role: ROLES.ADMIN });
  const create = t.mock.method(User, 'create', async (doc) => doc);
  const updateOne = t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));

  const result = await seedAdmin(undefined, { skipIfMissingPassword: false });

  assert.deepEqual(result, { action: 'upgraded', email: DEFAULT_ADMIN_EMAIL });
  assert.equal(create.mock.callCount(), 0);
  assert.equal(updateOne.mock.callCount(), 1);
  assert.deepEqual(updateOne.mock.calls[0].arguments, [
    { email: DEFAULT_ADMIN_EMAIL },
    { $set: { role: ROLES.SUPER_ADMIN } }
  ]);
});

test('seedAdmin is an idempotent no-op when user is already super_admin', async (t) => {
  const prevEmail = process.env.ADMIN_SEED_EMAIL;
  delete process.env.ADMIN_SEED_EMAIL;
  t.after(() => {
    if (prevEmail === undefined) delete process.env.ADMIN_SEED_EMAIL;
    else process.env.ADMIN_SEED_EMAIL = prevEmail;
  });

  mockFindOne(t, { _id: 'existing-super-admin-id', role: ROLES.SUPER_ADMIN });
  const create = t.mock.method(User, 'create', async (doc) => doc);
  const updateOne = t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 0 }));

  const result = await seedAdmin(undefined);

  assert.deepEqual(result, { action: 'exists', email: DEFAULT_ADMIN_EMAIL });
  assert.equal(create.mock.callCount(), 0);
  assert.equal(updateOne.mock.callCount(), 0);
});

test('seedAdmin throws when email belongs to a user or moderator', async (t) => {
  const updateOne = t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 0 }));

  mockFindOne(t, { _id: 'regular-user-id', role: ROLES.USER });
  await assert.rejects(
    () => seedAdmin('SecretPass!123'),
    /quyền khác/
  );

  mockFindOne(t, { _id: 'mod-user-id', role: ROLES.MODERATOR });
  await assert.rejects(
    () => seedAdmin('SecretPass!123'),
    /quyền khác/
  );

  assert.equal(updateOne.mock.callCount(), 0);
});

test('getAdminEmail normalizes ADMIN_SEED_EMAIL and falls back to DEFAULT_ADMIN_EMAIL', (t) => {
  const prevEmail = process.env.ADMIN_SEED_EMAIL;
  t.after(() => {
    if (prevEmail === undefined) delete process.env.ADMIN_SEED_EMAIL;
    else process.env.ADMIN_SEED_EMAIL = prevEmail;
  });

  process.env.ADMIN_SEED_EMAIL = '  Custom.Admin@Example.COM  ';
  assert.equal(getAdminEmail(), 'custom.admin@example.com');

  process.env.ADMIN_SEED_EMAIL = '   ';
  assert.equal(getAdminEmail(), DEFAULT_ADMIN_EMAIL);

  delete process.env.ADMIN_SEED_EMAIL;
  assert.equal(getAdminEmail(), DEFAULT_ADMIN_EMAIL);
});
