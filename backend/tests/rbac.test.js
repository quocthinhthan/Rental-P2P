const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const AuditLog = require('../models/AuditLog.model');
const Contract = require('../models/Contract.model');
const Dispute = require('../models/Dispute.model');
const IdentityProfile = require('../models/IdentityProfile.model');
const Item = require('../models/Item.model');
const Rental = require('../models/Rental.model');
const User = require('../models/User.model');

const {
  ROLES,
  PERMISSIONS,
  getPermissionsForRole,
  hasPermission,
  canModerateTargetRole
} = require('../constants/rbac.constant');
const {
  requirePermission,
  requireP2PUser
} = require('../middleware/auth.middleware');
const adminController = require('../controllers/admin.controller');
const authController = require('../controllers/auth.controller');
const disputesController = require('../controllers/disputes.controller');
const rentalsController = require('../controllers/rentals.controller');
const viewsController = require('../controllers/views.controller');
const uploadRouter = require('../routes/upload.routes');

const testSecret = process.env.JWT_SECRET ||= 'rbac-test-secret-key';

const createRes = () => {
  const res = {
    statusCode: 200,
    headers: {},
    set(key, value) {
      this.headers[key] = value;
      return this;
    },
    vary(key) {
      this.headers.Vary = key;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
  return res;
};

test('RBAC permission matrix and hierarchy helpers match DEC-08 specification', () => {
  assert.deepEqual(getPermissionsForRole(ROLES.USER), [PERMISSIONS.P2P_TRANSACT]);

  // Moderator permissions
  assert.equal(hasPermission(ROLES.MODERATOR, PERMISSIONS.P2P_TRANSACT), false);
  assert.equal(hasPermission(ROLES.MODERATOR, PERMISSIONS.DASHBOARD_READ), true);
  assert.equal(hasPermission(ROLES.MODERATOR, PERMISSIONS.ITEMS_MODERATE), true);
  assert.equal(hasPermission(ROLES.MODERATOR, PERMISSIONS.ITEM_REPORTS_RESOLVE), true);
  assert.equal(hasPermission(ROLES.MODERATOR, PERMISSIONS.USERS_READ_BASIC), true);
  assert.equal(hasPermission(ROLES.MODERATOR, PERMISSIONS.USERS_EKYC_READ), false);
  assert.equal(hasPermission(ROLES.MODERATOR, PERMISSIONS.USERS_MODERATE), false);
  assert.equal(hasPermission(ROLES.MODERATOR, PERMISSIONS.DISPUTES_READ), false);
  assert.equal(hasPermission(ROLES.MODERATOR, PERMISSIONS.AUDIT_LOGS_READ), false);
  assert.equal(hasPermission(ROLES.MODERATOR, PERMISSIONS.ROLES_MANAGE), false);

  // Admin permissions
  assert.equal(hasPermission(ROLES.ADMIN, PERMISSIONS.P2P_TRANSACT), false);
  assert.equal(hasPermission(ROLES.ADMIN, PERMISSIONS.USERS_EKYC_READ), true);
  assert.equal(hasPermission(ROLES.ADMIN, PERMISSIONS.DISPUTES_RESOLVE), true);
  assert.equal(hasPermission(ROLES.ADMIN, PERMISSIONS.RENTALS_READ_ANY), true);
  assert.equal(hasPermission(ROLES.ADMIN, PERMISSIONS.AUDIT_LOGS_READ), true);
  assert.equal(hasPermission(ROLES.ADMIN, PERMISSIONS.ROLES_MANAGE), false);

  // Super Admin permissions
  assert.equal(hasPermission(ROLES.SUPER_ADMIN, PERMISSIONS.P2P_TRANSACT), false);
  assert.equal(hasPermission(ROLES.SUPER_ADMIN, PERMISSIONS.ROLES_MANAGE), true);

  // Hierarchy rules
  assert.equal(canModerateTargetRole(ROLES.ADMIN, ROLES.USER), true);
  assert.equal(canModerateTargetRole(ROLES.ADMIN, ROLES.MODERATOR), false);
  assert.equal(canModerateTargetRole(ROLES.ADMIN, ROLES.ADMIN), false);
  assert.equal(canModerateTargetRole(ROLES.ADMIN, ROLES.SUPER_ADMIN), false);
  assert.equal(canModerateTargetRole(ROLES.SUPER_ADMIN, ROLES.MODERATOR), true);
  assert.equal(canModerateTargetRole(ROLES.SUPER_ADMIN, ROLES.ADMIN), true);
  assert.equal(canModerateTargetRole(ROLES.SUPER_ADMIN, ROLES.SUPER_ADMIN), true);
  assert.equal(canModerateTargetRole(ROLES.MODERATOR, ROLES.USER), false);
});

test('requireP2PUser blocks staff roles with STAFF_P2P_FORBIDDEN and allows user role', () => {
  for (const role of [ROLES.MODERATOR, ROLES.ADMIN, ROLES.SUPER_ADMIN]) {
    const req = { user: { _id: new mongoose.Types.ObjectId(), role } };
    const res = createRes();
    let called = false;
    requireP2PUser(req, res, () => { called = true; });
    assert.equal(called, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'STAFF_P2P_FORBIDDEN');
  }

  const userReq = { user: { _id: new mongoose.Types.ObjectId(), role: ROLES.USER } };
  const userRes = createRes();
  let userNext = false;
  requireP2PUser(userReq, userRes, () => { userNext = true; });
  assert.equal(userNext, true);
});

test('requirePermission enforces granular permissions for moderator, admin, and super_admin', () => {
  const disputeGuard = requirePermission(PERMISSIONS.DISPUTES_RESOLVE);
  const roleGuard = requirePermission(PERMISSIONS.ROLES_MANAGE);

  const modRes = createRes();
  disputeGuard({ user: { role: ROLES.MODERATOR } }, modRes, () => {
    assert.fail('moderator must not resolve disputes');
  });
  assert.equal(modRes.statusCode, 403);
  assert.equal(modRes.body.code, 'FORBIDDEN_PERMISSION');

  const adminRes = createRes();
  roleGuard({ user: { role: ROLES.ADMIN } }, adminRes, () => {
    assert.fail('admin must not manage roles');
  });
  assert.equal(adminRes.statusCode, 403);

  let superAdminNext = false;
  roleGuard({ user: { role: ROLES.SUPER_ADMIN } }, createRes(), () => {
    superAdminNext = true;
  });
  assert.equal(superAdminNext, true);
});

test('BR-RBAC-02: moderator gets masked user list/detail without CCCD, IdentityProfile, or AuditLogs', async (t) => {
  const targetId = new mongoose.Types.ObjectId();
  let capturedListProjection = '';
  let capturedDetailProjection = '';
  let identityQueried = false;
  let auditQueried = false;

  t.mock.method(User, 'find', () => ({
    select: (projection) => {
      capturedListProjection = projection;
      return {
        sort: () => ({ skip: () => ({ limit: async () => [{ _id: targetId, fullName: 'User A', role: ROLES.USER }] }) })
      };
    }
  }));
  t.mock.method(User, 'countDocuments', async () => 1);

  const listRes = createRes();
  await adminController.getAllUsers({
    user: { _id: new mongoose.Types.ObjectId(), role: ROLES.MODERATOR },
    query: {}
  }, listRes);

  assert.equal(listRes.statusCode, 200);
  assert.match(capturedListProjection, /-idCardNumber/);
  assert.match(capturedListProjection, /-idCardImages/);
  assert.match(capturedListProjection, /-bankAccount/);

  t.mock.method(User, 'findById', () => ({
    select: async (projection) => {
      capturedDetailProjection = projection;
      return { _id: targetId, fullName: 'User A', role: ROLES.USER };
    }
  }));
  t.mock.method(Item, 'countDocuments', async () => 0);
  t.mock.method(Rental, 'countDocuments', async () => 0);
  t.mock.method(Dispute, 'countDocuments', async () => 0);
  t.mock.method(IdentityProfile, 'findOne', () => {
    identityQueried = true;
    return { select: async () => ({ idNumberMasked: '****1234' }) };
  });
  t.mock.method(AuditLog, 'find', () => {
    auditQueried = true;
    return { sort: () => ({ populate: async () => [{ action: 'test' }] }) };
  });

  const detailRes = createRes();
  await adminController.getAdminUserDetail({
    user: { _id: new mongoose.Types.ObjectId(), role: ROLES.MODERATOR },
    params: { id: targetId.toString() }
  }, detailRes);

  assert.equal(detailRes.statusCode, 200);
  assert.match(capturedDetailProjection, /-idCardNumber/);
  assert.equal(identityQueried, false);
  assert.equal(auditQueried, false);
  assert.equal(detailRes.body.ekycProfile, null);
  assert.deepEqual(detailRes.body.auditLogs, []);

  // Verify getAdminItemDetail also masks owner CCCD/bankAccount for moderator
  let capturedItemOwnerProjection = '';
  t.mock.method(Item, 'findById', () => ({
    populate: async (_field, projection) => {
      capturedItemOwnerProjection = projection;
      return { _id: new mongoose.Types.ObjectId(), ownerId: { _id: targetId, fullName: 'Owner' } };
    }
  }));
  t.mock.method(Rental, 'find', () => ({
    sort: () => ({ populate: () => ({ populate: async () => [] }) })
  }));
  t.mock.method(require('../models/ItemReport.model'), 'find', () => ({
    sort: () => ({ populate: () => ({ populate: async () => [] }) })
  }));
  t.mock.method(Dispute, 'find', () => ({
    sort: () => ({ populate: () => ({ populate: async () => [] }) })
  }));
  t.mock.method(require('../models/Review.model'), 'find', () => ({
    sort: () => ({ populate: () => ({ populate: async () => [] }) })
  }));
  t.mock.method(Rental, 'aggregate', async () => []);

  const itemDetailRes = createRes();
  await adminController.getAdminItemDetail({
    user: { _id: new mongoose.Types.ObjectId(), role: ROLES.MODERATOR },
    params: { id: new mongoose.Types.ObjectId().toString() }
  }, itemDetailRes);
  assert.equal(itemDetailRes.statusCode, 200);
  assert.match(capturedItemOwnerProjection, /-idCardNumber/);
  assert.match(capturedItemOwnerProjection, /-idCardImages/);
  assert.match(capturedItemOwnerProjection, /-bankAccount/);
});

test('BR-RBAC-03 & BR-RBAC-04: updateUserStatus enforces anti-self-action, hierarchy, and last super_admin guard', async (t) => {
  const adminId = new mongoose.Types.ObjectId();
  const modId = new mongoose.Types.ObjectId();
  const superAdminId = new mongoose.Types.ObjectId();
  const otherSuperAdminId = new mongoose.Types.ObjectId();

  // 1. Anti-self-ban
  t.mock.method(User, 'findById', async () => ({ _id: adminId, role: ROLES.ADMIN }));
  const selfRes = createRes();
  await adminController.updateUserStatus({
    user: { _id: adminId, role: ROLES.ADMIN },
    params: { id: adminId.toString() },
    body: { isBanned: true }
  }, selfRes);
  assert.equal(selfRes.statusCode, 400);
  assert.equal(selfRes.body.code, 'CANNOT_MODIFY_SELF');

  // 2. Admin cannot ban moderator
  t.mock.method(User, 'findById', async () => ({ _id: modId, role: ROLES.MODERATOR }));
  const hierarchyRes = createRes();
  await adminController.updateUserStatus({
    user: { _id: adminId, role: ROLES.ADMIN },
    params: { id: modId.toString() },
    body: { isBanned: true }
  }, hierarchyRes);
  assert.equal(hierarchyRes.statusCode, 403);
  assert.equal(hierarchyRes.body.code, 'INSUFFICIENT_ROLE_HIERARCHY');

  // 3. Cannot ban last active super_admin
  t.mock.method(User, 'findById', async () => ({ _id: otherSuperAdminId, role: ROLES.SUPER_ADMIN, isBanned: false }));
  t.mock.method(User, 'countDocuments', async () => 0);
  const lastRes = createRes();
  await adminController.updateUserStatus({
    user: { _id: superAdminId, role: ROLES.SUPER_ADMIN },
    params: { id: otherSuperAdminId.toString() },
    body: { isBanned: true }
  }, lastRes);
  assert.equal(lastRes.statusCode, 400);
  assert.equal(lastRes.body.code, 'LAST_SUPER_ADMIN_REQUIRED');
});

test('BR-RBAC-01 & BR-RBAC-07: updateUserRole blocks active P2P users and logs audit on success', async (t) => {
  const superAdminId = new mongoose.Types.ObjectId();
  const targetUserId = new mongoose.Types.ObjectId();
  let savedRole = ROLES.USER;
  let auditPayload = null;

  const mockTarget = {
    _id: targetUserId,
    role: ROLES.USER,
    async save() {
      savedRole = this.role;
      return this;
    }
  };

  t.mock.method(User, 'findById', () => ({
    select: async () => mockTarget
  }));

  // Active rental blocks promotion to moderator
  t.mock.method(Rental, 'exists', async () => ({ _id: new mongoose.Types.ObjectId() }));
  t.mock.method(Item, 'exists', async () => null);

  const blockedRes = createRes();
  await adminController.updateUserRole({
    user: { _id: superAdminId, role: ROLES.SUPER_ADMIN },
    params: { id: targetUserId.toString() },
    body: { role: ROLES.MODERATOR, reason: 'Promote' }
  }, blockedRes);
  assert.equal(blockedRes.statusCode, 400);
  assert.equal(blockedRes.body.code, 'USER_HAS_ACTIVE_P2P_ACTIVITY');

  // Clean user succeeds & creates AuditLog
  t.mock.method(Rental, 'exists', async () => null);
  t.mock.method(Item, 'exists', async () => null);
  t.mock.method(AuditLog, 'create', async (payload) => {
    auditPayload = payload;
    return payload;
  });

  const okRes = createRes();
  await adminController.updateUserRole({
    user: { _id: superAdminId, role: ROLES.SUPER_ADMIN },
    params: { id: targetUserId.toString() },
    body: { role: ROLES.MODERATOR, reason: 'Assign content moderator' }
  }, okRes);
  assert.equal(okRes.statusCode, 200);
  assert.equal(savedRole, ROLES.MODERATOR);
  assert.equal(auditPayload.action, 'admin.user.update_role');
  assert.deepEqual(auditPayload.before, { role: ROLES.USER });
  assert.deepEqual(auditPayload.after, { role: ROLES.MODERATOR });
});

test('BR-RBAC-05: conflict of interest blocks self-moderation on disputes and items', async (t) => {
  const actorId = new mongoose.Types.ObjectId();
  const disputeId = new mongoose.Types.ObjectId();
  const rentalId = new mongoose.Types.ObjectId();
  const itemId = new mongoose.Types.ObjectId();

  t.mock.method(Dispute, 'findById', async () => ({
    _id: disputeId,
    rentalId,
    status: 'escalated'
  }));
  t.mock.method(Rental, 'findById', async () => ({
    _id: rentalId,
    itemId,
    ownerId: actorId,
    renterId: new mongoose.Types.ObjectId()
  }));

  const disputeRes = createRes();
  await disputesController.resolveDispute({
    user: { _id: actorId, role: ROLES.ADMIN },
    params: { id: disputeId.toString() },
    body: { adminDecision: 'Decision', winner: 'owner', penaltyType: 'none' }
  }, disputeRes);
  assert.equal(disputeRes.statusCode, 403);
  assert.equal(disputeRes.body.code, 'CONFLICT_OF_INTEREST');

  t.mock.method(Item, 'findById', async () => ({
    _id: itemId,
    ownerId: actorId,
    status: 'available'
  }));
  const itemRes = createRes();
  await adminController.updateItemStatus({
    user: { _id: actorId, role: ROLES.MODERATOR },
    params: { id: itemId.toString() },
    body: { status: 'delisted' }
  }, itemRes);
  assert.equal(itemRes.statusCode, 403);
  assert.equal(itemRes.body.code, 'CONFLICT_OF_INTEREST');
});

test('BR-RBAC-06: loginUser blocks suspended account and returns permissions[]; getMe returns permissions[]', async (t) => {
  const userId = new mongoose.Types.ObjectId();
  const futureDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);

  t.mock.method(User, 'findOne', async () => ({
    _id: userId,
    role: ROLES.USER,
    isBanned: false,
    suspendedUntil: futureDate,
    async matchPassword() { return true; }
  }));

  const suspendedRes = createRes();
  await authController.loginUser({
    body: { email: 'suspended@example.com', password: 'secret' }
  }, suspendedRes);
  assert.equal(suspendedRes.statusCode, 403);
  assert.equal(suspendedRes.body.code, 'ACCOUNT_SUSPENDED');
  assert.equal(suspendedRes.body.token, undefined);

  t.mock.method(User, 'findOne', async () => ({
    _id: userId,
    fullName: 'Mod',
    email: 'mod@example.com',
    role: ROLES.MODERATOR,
    isBanned: false,
    suspendedUntil: null,
    async matchPassword() { return true; }
  }));

  const loginRes = createRes();
  await authController.loginUser({
    body: { email: 'mod@example.com', password: 'secret' }
  }, loginRes);
  assert.equal(loginRes.statusCode, 200);
  assert.equal(loginRes.body.user.role, ROLES.MODERATOR);
  assert.ok(loginRes.body.user.permissions.includes(PERMISSIONS.ITEMS_MODERATE));
  assert.equal(loginRes.body.user.permissions.includes(PERMISSIONS.P2P_TRANSACT), false);

  const meRes = createRes();
  await authController.getMe({
    user: { _id: userId, role: ROLES.ADMIN }
  }, meRes);
  assert.equal(meRes.statusCode, 200);
  assert.ok(meRes.body.permissions.includes(PERMISSIONS.DISPUTES_RESOLVE));
});

test('BR-RBAC-06: contract read, delisted item detail read, and media delete respect permissions', async (t) => {
  const rentalId = new mongoose.Types.ObjectId();
  const contractId = new mongoose.Types.ObjectId();
  const ownerId = new mongoose.Types.ObjectId();
  const renterId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();
  const modId = new mongoose.Types.ObjectId();
  const itemId = new mongoose.Types.ObjectId();

  // Contract read: admin allowed, moderator denied
  t.mock.method(Rental, 'findById', async () => ({
    _id: rentalId,
    ownerId,
    renterId,
    contractId
  }));
  t.mock.method(Contract, 'findById', async () => ({ _id: contractId, rentalId }));

  const adminContractRes = createRes();
  await rentalsController.getContractByRentalId({
    user: { _id: adminId, role: ROLES.ADMIN },
    params: { id: rentalId.toString() }
  }, adminContractRes);
  assert.equal(adminContractRes.statusCode, 200);

  const modContractRes = createRes();
  await rentalsController.getContractByRentalId({
    user: { _id: modId, role: ROLES.MODERATOR },
    params: { id: rentalId.toString() }
  }, modContractRes);
  assert.equal(modContractRes.statusCode, 403);

  // Delisted item detail: moderator allowed, unrelated user gets 404
  t.mock.method(Item, 'findById', () => ({
    populate: async () => ({
      _id: itemId,
      status: 'delisted',
      delistedByAdmin: true,
      ownerId: { _id: ownerId, fullName: 'Owner' }
    })
  }));
  t.mock.method(Rental, 'find', () => ({ select: async () => [] }));

  let activeAccount = { _id: modId, role: ROLES.MODERATOR, favorites: [] };
  t.mock.method(User, 'findById', () => ({ select: async () => activeAccount }));

  const modToken = jwt.sign({ id: modId.toString() }, testSecret, { expiresIn: 60 });
  const modItemRes = createRes();
  await viewsController.getItemDetailView({
    params: { id: itemId.toString() },
    headers: { authorization: `Bearer ${modToken}` }
  }, modItemRes);
  assert.equal(modItemRes.statusCode, 200);

  activeAccount = { _id: renterId, role: ROLES.USER, favorites: [] };
  const userToken = jwt.sign({ id: renterId.toString() }, testSecret, { expiresIn: 60 });
  const userItemRes = createRes();
  await viewsController.getItemDetailView({
    params: { id: itemId.toString() },
    headers: { authorization: `Bearer ${userToken}` }
  }, userItemRes);
  assert.equal(userItemRes.statusCode, 404);

  // Cloudinary delete permission
  const foreignPublicId = `users/${ownerId.toString()}/photo-1`;
  assert.equal(uploadRouter.canDeletePublicId(foreignPublicId, { _id: adminId, role: ROLES.ADMIN }), true);
  assert.equal(uploadRouter.canDeletePublicId(foreignPublicId, { _id: modId, role: ROLES.MODERATOR }), false);
  assert.equal(uploadRouter.canDeletePublicId(foreignPublicId, { _id: ownerId, role: ROLES.USER }), true);
});
