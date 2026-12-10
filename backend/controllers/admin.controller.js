// backend/controllers/admin.controller.js
const mongoose = require('mongoose');
const User = require('../models/User.model');
const Item = require('../models/Item.model');
const Rental = require('../models/Rental.model');
const Dispute = require('../models/Dispute.model');
const Review = require('../models/Review.model');
const ItemReport = require('../models/ItemReport.model');
const AuditLog = require('../models/AuditLog.model');
const IdentityProfile = require('../models/IdentityProfile.model');
const { ItemStatus } = require('../enums/item.enum');
const { RentalStatus, PaymentStatus } = require('../enums/rental.enum');
const { DisputeStatus } = require('../enums/dispute.enum');
const { ItemReportStatus, ItemReportAction } = require('../models/ItemReport.model');
const {
  recalculateUserTrustScore,
  getTrustLevelFromScore
} = require('../services/trustScore.service');
const { ACTIVE_BOOKING_STATUSES } = require('../services/itemAvailability.service');
const {
  ROLES,
  PERMISSIONS,
  isValidRole,
  isStaffRole,
  hasPermission,
  canModerateTargetRole
} = require('../constants/rbac.constant');

const getAdminUserProjection = (actor) => (
  hasPermission(actor, PERMISSIONS.USERS_EKYC_READ)
    ? '-password -resetPasswordToken -resetPasswordExpire'
    : '-password -resetPasswordToken -resetPasswordExpire -idCardNumber -idCardImages -bankAccount'
);

const countActiveSuperAdmins = async (excludeUserId = null) => {
  const query = {
    role: ROLES.SUPER_ADMIN,
    isBanned: false,
    $or: [
      { suspendedUntil: null },
      { suspendedUntil: { $lte: new Date() } }
    ]
  };
  if (excludeUserId) {
    query._id = { $ne: excludeUserId };
  }
  return User.countDocuments(query);
};

const MAX_LIMIT = 100;
const RISKY_TRUST_SCORE_THRESHOLD = 40;
const DASHBOARD_RANGES = {
  '7d': 7,
  '30d': 30,
  '90d': 90
};

const escapeRegex = (value = '') => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const parsePositiveInt = (value, defaultValue, max = MAX_LIMIT) => {
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < 1) return defaultValue;
  return Math.min(parsed, max);
};

const isObjectId = (value) => mongoose.Types.ObjectId.isValid(value);

const toObjectId = (value) => new mongoose.Types.ObjectId(value);

const createAuditLog = async ({ req, action, targetType, targetId, before, after, reason = '', metadata = {} }) => {
  await AuditLog.create({
    actorId: req.user._id,
    action,
    targetType,
    targetId,
    before,
    after,
    reason,
    metadata
  });
};

const getDateRange = (range) => {
  const days = DASHBOARD_RANGES[range] || DASHBOARD_RANGES['7d'];
  const startDate = new Date();
  startDate.setHours(0, 0, 0, 0);
  startDate.setDate(startDate.getDate() - (days - 1));

  return { days, startDate };
};

const normalizeDateBuckets = (days, values, valueKey) => {
  const map = values.reduce((acc, item) => {
    acc[item._id] = item[valueKey] || 0;
    return acc;
  }, {});

  return Array.from({ length: days }).map((_, index) => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - (days - 1 - index));
    const key = date.toISOString().slice(0, 10);

    return {
      date: key,
      [valueKey]: map[key] || 0
    };
  });
};

const countByStatus = async (Model, field = 'status') => {
  const rows = await Model.aggregate([
    { $group: { _id: `$${field}`, count: { $sum: 1 } } }
  ]);

  return rows.reduce((acc, row) => {
    acc[row._id || 'unknown'] = row.count;
    return acc;
  }, {});
};

const findActiveRentalForItem = (itemId) => Rental.findOne({
  itemId,
  status: { $in: ACTIVE_BOOKING_STATUSES }
}).select('_id status');

// GET /api/admin/users
exports.getAllUsers = async (req, res) => {
  try {
    const page = parsePositiveInt(req.query.page, 1, 10000);
    const limit = parsePositiveInt(req.query.limit, 20);
    const skip = (page - 1) * limit;

    const match = {};

    // Search filter (fullName, email, phoneNumber)
    if (req.query.search) {
      const searchRegex = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      match.$or = [
        { fullName: searchRegex },
        { email: searchRegex },
        { phoneNumber: searchRegex }
      ];
    }

    // Role filter
    if (req.query.role && req.query.role !== 'all') {
      match.role = req.query.role;
    }

    // eKYC Status filter
    if (req.query.ekycStatus && req.query.ekycStatus !== 'all') {
      match.ekycStatus = req.query.ekycStatus;
    }

    // Account Status filter (banned, suspended, active)
    if (req.query.status && req.query.status !== 'all') {
      if (req.query.status === 'banned') {
        match.isBanned = true;
      } else if (req.query.status === 'suspended') {
        match.isBanned = false;
        match.suspendedUntil = { $ne: null, $gt: new Date() };
      } else if (req.query.status === 'active') {
        match.isBanned = false;
        match.$or = [
          { suspendedUntil: null },
          { suspendedUntil: { $lte: new Date() } }
        ];
      }
    }

    // Sorting
    let sort = { createdAt: -1 };
    if (req.query.sortBy) {
      const sortField = req.query.sortBy;
      const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;
      sort = { [sortField]: sortOrder };
    }

    const userProjection = getAdminUserProjection(req.user);

    const [users, total] = await Promise.all([
      User.find(match)
        .select(userProjection)
        .sort(sort)
        .skip(skip)
        .limit(limit),
      User.countDocuments(match)
    ]);

    res.status(200).json({
      users,
      pagination: {
        currentPage: page,
        limitPerPage: limit,
        totalItems: total,
        totalPages: Math.ceil(total / limit) || 1,
        hasMore: page * limit < total
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// PATCH /api/admin/users/:id/status
exports.updateUserStatus = async (req, res) => {
  const { isBanned, suspendedUntil, reason = '' } = req.body;

  try {
    if (!isObjectId(req.params.id)) {
      return res.status(400).json({ message: 'User ID khong hop le' });
    }

    if (typeof isBanned !== 'boolean') {
      return res.status(400).json({ message: 'isBanned phai la boolean' });
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (req.user._id.equals(user._id)) {
      return res.status(400).json({
        code: 'CANNOT_MODIFY_SELF',
        message: 'Không thể tự khóa hoặc đình chỉ tài khoản của chính mình.'
      });
    }

    if (!canModerateTargetRole(req.user, user)) {
      return res.status(403).json({
        code: 'INSUFFICIENT_ROLE_HIERARCHY',
        message: 'Bạn không có quyền thay đổi trạng thái của tài khoản có vai trò này.'
      });
    }

    let nextSuspendedUntil = user.suspendedUntil;
    if (Object.prototype.hasOwnProperty.call(req.body, 'suspendedUntil')) {
      nextSuspendedUntil = suspendedUntil ? new Date(suspendedUntil) : null;
      if (suspendedUntil && Number.isNaN(nextSuspendedUntil.getTime())) {
        return res.status(400).json({ message: 'suspendedUntil khong hop le' });
      }
    }

    const willRestrictSuperAdmin = user.role === ROLES.SUPER_ADMIN && (
      isBanned === true || (nextSuspendedUntil && nextSuspendedUntil > new Date())
    );
    if (willRestrictSuperAdmin) {
      const remainingSuperAdmins = await countActiveSuperAdmins(user._id);
      if (remainingSuperAdmins < 1) {
        return res.status(400).json({
          code: 'LAST_SUPER_ADMIN_REQUIRED',
          message: 'Hệ thống phải duy trì ít nhất một tài khoản Super Admin đang hoạt động.'
        });
      }
    }

    const before = { isBanned: user.isBanned, suspendedUntil: user.suspendedUntil, trustScore: user.trustScore };
    user.isBanned = isBanned;
    user.suspendedUntil = nextSuspendedUntil;
    await user.save();
    const updatedTrustUser = await recalculateUserTrustScore(user._id);

    await createAuditLog({
      req,
      action: 'admin.user.update_status',
      targetType: 'User',
      targetId: user._id,
      before,
      after: {
        isBanned: user.isBanned,
        suspendedUntil: user.suspendedUntil,
        trustScore: updatedTrustUser?.trustScore
      },
      reason
    });

    res.status(200).json({
      message: 'User status updated',
      user: updatedTrustUser
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
};

// GET /api/admin/users/:id
exports.getAdminUserDetail = async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) {
      return res.status(400).json({ message: 'User ID khong hop le' });
    }

    const canReadEkyc = hasPermission(req.user, PERMISSIONS.USERS_EKYC_READ);
    const canReadAuditLogs = hasPermission(req.user, PERMISSIONS.AUDIT_LOGS_READ);
    const userProjection = getAdminUserProjection(req.user);

    const user = await User.findById(req.params.id).select(userProjection);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const [
      itemCount,
      ownerRentalCount,
      renterRentalCount,
      disputeCount,
      auditLogs,
      identityProfile
    ] = await Promise.all([
      Item.countDocuments({ ownerId: user._id }),
      Rental.countDocuments({ ownerId: user._id }),
      Rental.countDocuments({ renterId: user._id }),
      Dispute.countDocuments({ $or: [{ reporterId: user._id }, { penalizeUserId: user._id }] }),
      canReadAuditLogs
        ? AuditLog.find({
          $or: [
            { targetId: user._id, targetType: 'User' },
            { actorId: user._id }
          ]
        })
          .sort({ createdAt: -1 })
          .populate('actorId', 'fullName email')
        : Promise.resolve([]),
      canReadEkyc
        ? IdentityProfile.findOne({ userId: user._id })
          .select('isActive idNumberMasked fullName expiryRaw expiryDate isPermanentExpiry verificationMethod documentSpoofCheckPassed documentOcrPassed faceMatchingVerified faceMatchVerified livenessVerified cccdOwnershipVerified livenessResults policyVersion verifiedAt revokedAt revokedReason')
        : Promise.resolve(null)
    ]);

    res.status(200).json({
      user,
      ekycProfile: identityProfile || null,
      stats: {
        itemCount,
        ownerRentalCount,
        renterRentalCount,
        disputeCount,
      },
      auditLogs
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// PATCH /api/admin/users/:id/require-ekyc
exports.requireUserEkycReverification = async (req, res) => {
  const { reason = '' } = req.body || {};

  try {
    if (!isObjectId(req.params.id)) {
      return res.status(400).json({ message: 'User ID khong hop le' });
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (req.user._id.equals(user._id)) {
      return res.status(400).json({
        code: 'CANNOT_MODIFY_SELF',
        message: 'Không thể tự thu hồi eKYC của chính mình.'
      });
    }

    if (user.role !== ROLES.USER) {
      return res.status(400).json({
        code: 'EKYC_NOT_APPLICABLE_TO_STAFF',
        message: 'Chỉ áp dụng yêu cầu xác minh lại eKYC cho tài khoản người dùng P2P.'
      });
    }

    if (!canModerateTargetRole(req.user, user)) {
      return res.status(403).json({
        code: 'INSUFFICIENT_ROLE_HIERARCHY',
        message: 'Bạn không có quyền thu hồi eKYC của tài khoản này.'
      });
    }

    const before = {
      ekycStatus: user.ekycStatus,
      verificationMethod: user.verificationMethod,
      trustScore: user.trustScore
    };

    user.ekycStatus = 'unverified';
    user.ekycVerifiedAt = null;
    user.ekycExpiresAt = null;
    await user.save();

    await IdentityProfile.findOneAndUpdate(
      { userId: user._id, isActive: true },
      {
        $set: {
          isActive: false,
          revokedAt: new Date(),
          revokedReason: String(reason || 'Admin yêu cầu xác minh lại danh tính').trim()
        }
      }
    );

    const updatedTrustUser = await recalculateUserTrustScore(user._id);

    await createAuditLog({
      req,
      action: 'admin.user.update_ekyc',
      targetType: 'User',
      targetId: user._id,
      before,
      after: {
        ekycStatus: 'unverified',
        trustScore: updatedTrustUser?.trustScore
      },
      reason: String(reason || 'Yêu cầu xác minh lại danh tính (eKYC)').trim()
    });

    return res.status(200).json({
      message: 'Đã chuyển trạng thái tài khoản sang yêu cầu xác minh lại danh tính (eKYC).',
      user: updatedTrustUser
    });
  } catch {
    return res.status(500).json({ message: 'Server error' });
  }
};

// PATCH /api/admin/users/:id/role
exports.updateUserRole = async (req, res) => {
  const { role, reason = '' } = req.body || {};

  try {
    if (!isObjectId(req.params.id)) {
      return res.status(400).json({ message: 'User ID khong hop le' });
    }

    if (!isValidRole(role)) {
      return res.status(400).json({
        code: 'INVALID_ROLE',
        message: 'Vai trò không hợp lệ.'
      });
    }

    const user = await User.findById(req.params.id).select('-password -resetPasswordToken -resetPasswordExpire');
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (req.user._id.equals(user._id)) {
      return res.status(400).json({
        code: 'CANNOT_MODIFY_SELF',
        message: 'Không thể tự thay đổi vai trò của chính mình.'
      });
    }

    if (user.role === role) {
      return res.status(200).json({
        message: 'Vai trò người dùng không thay đổi.',
        user
      });
    }

    if (user.role === ROLES.SUPER_ADMIN && role !== ROLES.SUPER_ADMIN) {
      const remainingSuperAdmins = await countActiveSuperAdmins(user._id);
      if (remainingSuperAdmins < 1) {
        return res.status(400).json({
          code: 'LAST_SUPER_ADMIN_REQUIRED',
          message: 'Hệ thống phải duy trì ít nhất một tài khoản Super Admin đang hoạt động.'
        });
      }
    }

    if (user.role === ROLES.USER && isStaffRole(role)) {
      const openRentalStatuses = [...ACTIVE_BOOKING_STATUSES, RentalStatus.PENDING_PAYMENT];
      const [hasOpenRental, hasActiveItem] = await Promise.all([
        Rental.exists({
          $or: [{ ownerId: user._id }, { renterId: user._id }],
          status: { $in: openRentalStatuses }
        }),
        Item.exists({
          ownerId: user._id,
          status: { $ne: ItemStatus.DELISTED }
        })
      ]);

      if (hasOpenRental || hasActiveItem) {
        return res.status(400).json({
          code: 'USER_HAS_ACTIVE_P2P_ACTIVITY',
          message: 'Không thể nâng cấp tài khoản đang có đơn thuê mở hoặc sản phẩm đang hiển thị lên vai trò nội bộ. Vui lòng hoàn tất/ẩn trước hoặc tạo tài khoản nội bộ riêng.'
        });
      }
    }

    const previousRole = user.role;
    user.role = role;
    await user.save();

    await createAuditLog({
      req,
      action: 'admin.user.update_role',
      targetType: 'User',
      targetId: user._id,
      before: { role: previousRole },
      after: { role: user.role },
      reason: String(reason || '').trim()
    });

    return res.status(200).json({
      message: 'Cập nhật vai trò thành công',
      user
    });
  } catch (error) {
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// GET /api/admin/audit-logs
exports.getAdminAuditLogs = async (req, res) => {
  try {
    const page = parsePositiveInt(req.query.page, 1, 10000);
    const limit = parsePositiveInt(req.query.limit, 20);
    const skip = (page - 1) * limit;

    const match = {};

    if (req.query.action) {
      match.action = req.query.action;
    }

    if (req.query.targetType) {
      match.targetType = req.query.targetType;
    }

    if (req.query.search) {
      const searchRegex = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      const matchedUsers = await User.find({
        $or: [
          { fullName: searchRegex },
          { email: searchRegex }
        ]
      }).select('_id');
      const userIds = matchedUsers.map(u => u._id);
      match.$or = [
        { actorId: { $in: userIds } },
        { reason: searchRegex }
      ];
    }

    const [auditLogs, total] = await Promise.all([
      AuditLog.find(match)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('actorId', 'fullName email role'),
      AuditLog.countDocuments(match)
    ]);

    res.status(200).json({
      auditLogs,
      pagination: {
        currentPage: page,
        limitPerPage: limit,
        totalItems: total,
        totalPages: Math.ceil(total / limit) || 1,
        hasMore: page * limit < total
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};


// GET /api/admin/dashboard/overview
exports.getDashboardOverview = async (req, res) => {
  try {
    const [
      totalUsers,
      totalItems,
      itemStatusCounts,
      rentalStatusCounts,
      financeRows,
      heldDepositRows,
      totalDisputes,
      disputeStatusCounts,
      bannedUsers
    ] = await Promise.all([
      User.countDocuments({}),
      Item.countDocuments({}),
      countByStatus(Item),
      countByStatus(Rental),
      Rental.aggregate([
        {
          $group: {
            _id: null,
            rentalFee: { $sum: { $ifNull: ['$rentalFee', 0] } },
            commissionAmount: { $sum: { $ifNull: ['$commissionAmount', 0] } }
          }
        }
      ]),
      Rental.aggregate([
        {
          $match: {
            paymentStatus: PaymentStatus.ESCROWED,
            status: { $in: [RentalStatus.PENDING_CONFIRMATION, RentalStatus.CONFIRMED, RentalStatus.IN_PROGRESS, RentalStatus.DISPUTED] }
          }
        },
        { $group: { _id: null, depositAmount: { $sum: { $ifNull: ['$depositAmount', 0] } } } }
      ]),
      Dispute.countDocuments({}),
      countByStatus(Dispute),
      User.countDocuments({ isBanned: true })
    ]);

    res.status(200).json({
      users: {
        total: totalUsers,
        banned: bannedUsers
      },
      items: {
        total: totalItems,
        available: itemStatusCounts[ItemStatus.AVAILABLE] || 0,
        rented: itemStatusCounts[ItemStatus.RENTED] || 0,
        delisted: itemStatusCounts[ItemStatus.DELISTED] || 0,
        byStatus: itemStatusCounts
      },
      rentals: {
        total: Object.values(rentalStatusCounts).reduce((sum, count) => sum + count, 0),
        byStatus: rentalStatusCounts
      },
      finance: {
        rentalFee: financeRows[0]?.rentalFee || 0,
        commissionAmount: financeRows[0]?.commissionAmount || 0,
        heldDepositAmount: heldDepositRows[0]?.depositAmount || 0
      },
      disputes: {
        total: totalDisputes,
        escalated: disputeStatusCounts[DisputeStatus.ESCALATED] || 0,
        resolved: disputeStatusCounts[DisputeStatus.RESOLVED] || 0,
        byStatus: disputeStatusCounts
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// GET /api/admin/dashboard/charts?range=7d|30d|90d
exports.getDashboardCharts = async (req, res) => {
  try {
    const { days, startDate } = getDateRange(req.query.range);
    const byDayProject = { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } };

    const [rentalsByDay, revenueByDay, usersByDay, disputesByDay] = await Promise.all([
      Rental.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        { $group: { _id: byDayProject, count: { $sum: 1 } } },
        { $sort: { _id: 1 } }
      ]),
      Rental.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        { $group: { _id: byDayProject, rentalFee: { $sum: { $ifNull: ['$rentalFee', 0] } } } },
        { $sort: { _id: 1 } }
      ]),
      User.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        { $group: { _id: byDayProject, count: { $sum: 1 } } },
        { $sort: { _id: 1 } }
      ]),
      Dispute.aggregate([
        { $match: { createdAt: { $gte: startDate } } },
        { $group: { _id: byDayProject, count: { $sum: 1 } } },
        { $sort: { _id: 1 } }
      ])
    ]);

    res.status(200).json({
      range: req.query.range && DASHBOARD_RANGES[req.query.range] ? req.query.range : '7d',
      rentalsByDay: normalizeDateBuckets(days, rentalsByDay, 'count'),
      revenueByDay: normalizeDateBuckets(days, revenueByDay, 'rentalFee'),
      usersByDay: normalizeDateBuckets(days, usersByDay, 'count'),
      disputesByDay: normalizeDateBuckets(days, disputesByDay, 'count')
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// GET /api/admin/dashboard/top-items?limit=10
exports.getTopItems = async (req, res) => {
  try {
    const limit = parsePositiveInt(req.query.limit, 10);
    const rows = await Rental.aggregate([
      {
        $group: {
          _id: '$itemId',
          rentalCount: { $sum: 1 },
          revenue: { $sum: { $ifNull: ['$rentalFee', 0] } },
          rentalIds: { $addToSet: '$_id' }
        }
      },
      {
        $lookup: {
          from: 'items',
          localField: '_id',
          foreignField: '_id',
          as: 'item'
        }
      },
      { $unwind: '$item' },
      {
        $lookup: {
          from: 'disputes',
          localField: 'rentalIds',
          foreignField: 'rentalId',
          as: 'disputes'
        }
      },
      {
        $project: {
          _id: '$item._id',
          code: '$item.code',
          name: '$item.name',
          category: '$item.category',
          status: '$item.status',
          pricePerDay: '$item.pricePerDay',
          mainImage: { $arrayElemAt: ['$item.images', 0] },
          ownerId: '$item.ownerId',
          rentalCount: 1,
          revenue: 1,
          disputeCount: { $size: '$disputes' }
        }
      },
      { $sort: { rentalCount: -1, revenue: -1, disputeCount: -1 } },
      { $limit: limit }
    ]);

    res.status(200).json(rows);
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// GET /api/admin/dashboard/top-users?limit=10&type=owners|renters|risky
exports.getTopUsers = async (req, res) => {
  try {
    const limit = parsePositiveInt(req.query.limit, 10);
    const type = ['owners', 'renters', 'risky'].includes(req.query.type) ? req.query.type : 'owners';
    const sort = type === 'renters'
      ? { renterRentalCount: -1, disputeCount: -1 }
      : type === 'risky'
        ? { isBanned: -1, disputeCount: -1, trustScore: 1 }
        : { ownerRentalCount: -1, itemCount: -1 };

    const users = await User.aggregate([
      {
        $lookup: {
          from: 'items',
          localField: '_id',
          foreignField: 'ownerId',
          as: 'items'
        }
      },
      {
        $lookup: {
          from: 'rentals',
          localField: '_id',
          foreignField: 'ownerId',
          as: 'ownerRentals'
        }
      },
      {
        $lookup: {
          from: 'rentals',
          localField: '_id',
          foreignField: 'renterId',
          as: 'renterRentals'
        }
      },
      {
        $lookup: {
          from: 'disputes',
          localField: '_id',
          foreignField: 'reporterId',
          as: 'reportedDisputes'
        }
      },
      {
        $lookup: {
          from: 'disputes',
          localField: 'ownerRentals._id',
          foreignField: 'rentalId',
          as: 'ownerDisputes'
        }
      },
      {
        $lookup: {
          from: 'disputes',
          localField: 'renterRentals._id',
          foreignField: 'rentalId',
          as: 'renterDisputes'
        }
      },
      {
        $addFields: {
          itemCount: { $size: '$items' },
          ownerRentalCount: { $size: '$ownerRentals' },
          renterRentalCount: { $size: '$renterRentals' },
          disputeCount: {
            $size: {
              $setUnion: [
                '$reportedDisputes._id',
                '$ownerDisputes._id',
                '$renterDisputes._id'
              ]
            }
          }
        }
      },
      {
        $match: type === 'owners'
          ? { $or: [{ itemCount: { $gt: 0 } }, { ownerRentalCount: { $gt: 0 } }] }
          : type === 'renters'
            ? { renterRentalCount: { $gt: 0 } }
            : { $or: [{ disputeCount: { $gt: 1 } }, { isBanned: true }, { trustScore: { $lt: RISKY_TRUST_SCORE_THRESHOLD } }] }
      },
      {
        $project: {
          password: 0,
          items: 0,
          ownerRentals: 0,
          renterRentals: 0,
          reportedDisputes: 0,
          ownerDisputes: 0,
          renterDisputes: 0,
          idCardImages: 0,
          idCardNumber: 0,
          bankAccount: 0,
          resetPasswordToken: 0,
          resetPasswordExpire: 0
        }
      },
      { $sort: sort },
      { $limit: limit }
    ]);

    res.status(200).json({
      type,
      riskyThreshold: type === 'risky' ? RISKY_TRUST_SCORE_THRESHOLD : undefined,
      users: users.map((user) => ({
        ...user,
        trustLevel: getTrustLevelFromScore(user.trustScore ?? 50)
      }))
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// GET /api/admin/items?page=1&limit=20&status=&category=&search=&ownerId=&ownerSearch=
exports.getAdminItems = async (req, res) => {
  try {
    const page = parsePositiveInt(req.query.page, 1, 10000);
    const limit = parsePositiveInt(req.query.limit, 20);
    const skip = (page - 1) * limit;
    const match = {};

    if (req.query.status) {
      if (!Object.values(ItemStatus).includes(req.query.status)) {
        return res.status(400).json({ message: 'Trang thai item khong hop le' });
      }
      match.status = req.query.status;
    }

    if (req.query.category) {
      match.category = { $regex: escapeRegex(req.query.category.trim()), $options: 'i' };
    }

    if (req.query.search) {
      match.name = { $regex: escapeRegex(req.query.search.trim()), $options: 'i' };
    }

    if (req.query.ownerId) {
      if (!isObjectId(req.query.ownerId)) {
        return res.status(400).json({ message: 'Owner ID khong hop le' });
      }
      match.ownerId = toObjectId(req.query.ownerId);
    }

    const ownerSearch = req.query.ownerSearch?.trim() || '';

    // Common lookup stages (used in both data and count pipelines)
    const ownerLookup = [
      { $lookup: { from: 'users', localField: 'ownerId', foreignField: '_id', as: 'owner' } },
      { $unwind: { path: '$owner', preserveNullAndEmptyArrays: true } },
    ];

    const ownerMatchStage = ownerSearch ? [{
      $match: {
        $or: [
          { 'owner.fullName': { $regex: escapeRegex(ownerSearch), $options: 'i' } },
          { 'owner.email': { $regex: escapeRegex(ownerSearch), $options: 'i' } }
        ]
      }
    }] : [];

    const projectStage = {
      $project: {
        code: 1, name: 1, description: 1, category: 1, images: 1, pricePerDay: 1,
        baseValue: 1, depositPercentage: 1, address: 1, status: 1,
        isFeatured: 1, createdAt: 1, updatedAt: 1,
        rentalCount: { $size: '$rentals' },
        disputeCount: { $size: '$disputes' },
        owner: {
          _id: '$owner._id', fullName: '$owner.fullName', email: '$owner.email',
          phoneNumber: '$owner.phoneNumber', avatarUrl: '$owner.avatarUrl',
          trustScore: '$owner.trustScore', isBanned: '$owner.isBanned'
        }
      }
    };

    const [items, countRows] = await Promise.all([
      Item.aggregate([
        { $match: match },
        ...ownerLookup,
        ...ownerMatchStage,
        { $sort: { createdAt: -1 } },
        { $skip: skip },
        { $limit: limit },
        { $lookup: { from: 'rentals', localField: '_id', foreignField: 'itemId', as: 'rentals' } },
        { $lookup: { from: 'disputes', localField: 'rentals._id', foreignField: 'rentalId', as: 'disputes' } },
        projectStage,
      ]),
      ownerSearch
        ? Item.aggregate([
          { $match: match },
          ...ownerLookup,
          ...ownerMatchStage,
          { $count: 'total' }
        ])
        : Item.countDocuments(match).then((n) => [{ total: n }])
    ]);

    const total = (Array.isArray(countRows) ? countRows[0]?.total : countRows) || 0;

    res.status(200).json({
      items,
      pagination: {
        currentPage: page,
        limitPerPage: limit,
        totalItems: total,
        totalPages: Math.ceil(total / limit) || 1,
        hasMore: page * limit < total
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// GET /api/admin/items/:id

exports.getAdminItemDetail = async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Item ID khong hop le' });
    }

    const userProjection = getAdminUserProjection(req.user);
    const item = await Item.findById(req.params.id).populate('ownerId', userProjection);
    if (!item) {
      return res.status(404).json({ message: 'Item not found' });
    }

    const [rentals, reports] = await Promise.all([
      Rental.find({ itemId: item._id })
        .sort({ createdAt: -1 })
        .populate('renterId', 'fullName email phoneNumber trustScore isBanned')
        .populate('ownerId', 'fullName email phoneNumber trustScore isBanned'),
      ItemReport.find({ itemId: item._id })
        .sort({ createdAt: -1 })
        .populate('reporterId', 'fullName email phoneNumber trustScore isBanned')
        .populate('resolvedBy', 'fullName email')
    ]);

    const rentalIds = rentals.map((rental) => rental._id);
    const [disputes, reviews, financeRows] = await Promise.all([
      Dispute.find({ rentalId: { $in: rentalIds } })
        .sort({ createdAt: -1 })
        .populate('reporterId', 'fullName email phoneNumber trustScore isBanned')
        .populate('resolvedBy', 'fullName email'),
      Review.find({ rentalId: { $in: rentalIds } })
        .sort({ createdAt: -1 })
        .populate('reviewerId', 'fullName email avatarUrl')
        .populate('revieweeId', 'fullName email avatarUrl'),
      Rental.aggregate([
        { $match: { itemId: item._id } },
        {
          $group: {
            _id: null,
            rentalCount: { $sum: 1 },
            revenue: { $sum: { $ifNull: ['$rentalFee', 0] } },
            commissionAmount: { $sum: { $ifNull: ['$commissionAmount', 0] } },
            depositAmount: { $sum: { $ifNull: ['$depositAmount', 0] } }
          }
        }
      ])
    ]);

    res.status(200).json({
      item,
      owner: item.ownerId,
      rentals,
      disputes,
      reviews,
      reports,
      stats: {
        rentalCount: financeRows[0]?.rentalCount || 0,
        disputeCount: disputes.length,
        reviewCount: reviews.length,
        reportCount: reports.length,
        revenue: financeRows[0]?.revenue || 0,
        commissionAmount: financeRows[0]?.commissionAmount || 0,
        depositAmount: financeRows[0]?.depositAmount || 0
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// PATCH /api/admin/items/:id/status
exports.updateItemStatus = async (req, res) => {
  const { status, reason = '' } = req.body;

  try {
    if (!isObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Item ID khong hop le' });
    }

    if (!Object.values(ItemStatus).includes(status)) {
      return res.status(400).json({ message: 'Trang thai item khong hop le' });
    }

    const item = await Item.findById(req.params.id);
    if (!item) {
      return res.status(404).json({ message: 'Item not found' });
    }

    if (item.ownerId && item.ownerId.equals(req.user._id)) {
      return res.status(403).json({
        code: 'CONFLICT_OF_INTEREST',
        message: 'Không thể tự kiểm duyệt sản phẩm thuộc sở hữu của chính mình.'
      });
    }

    if (status !== ItemStatus.RENTED) {
      const activeRental = await findActiveRentalForItem(item._id);
      if (activeRental) {
        return res.status(400).json({
          message: 'Khong the doi item dang co don thue active sang trang thai nay',
          activeRental
        });
      }
    }

    const before = {
      status: item.status,
      delistedByAdmin: Boolean(item.delistedByAdmin),
      adminDelistReason: item.adminDelistReason || ''
    };
    item.status = status;
    if (status === ItemStatus.DELISTED) {
      item.delistedByAdmin = true;
      item.adminDelistReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
    } else {
      item.delistedByAdmin = false;
      item.adminDelistReason = '';
    }
    item.markModified('status');
    await item.save();

    await createAuditLog({
      req,
      action: 'admin.item.update_status',
      targetType: 'Item',
      targetId: item._id,
      before,
      after: {
        status: item.status,
        delistedByAdmin: item.delistedByAdmin,
        adminDelistReason: item.adminDelistReason
      },
      reason
    });

    res.status(200).json({ message: 'Item status updated', item });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// PATCH /api/admin/items/:id/feature
exports.updateItemFeature = async (req, res) => {
  const { isFeatured } = req.body;

  try {
    if (!isObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Item ID khong hop le' });
    }

    if (typeof isFeatured !== 'boolean') {
      return res.status(400).json({ message: 'isFeatured phai la boolean' });
    }

    const item = await Item.findById(req.params.id);
    if (!item) {
      return res.status(404).json({ message: 'Item not found' });
    }

    if (item.ownerId && item.ownerId.equals(req.user._id)) {
      return res.status(403).json({
        code: 'CONFLICT_OF_INTEREST',
        message: 'Không thể tự ghim nổi bật sản phẩm thuộc sở hữu của chính mình.'
      });
    }

    const before = { isFeatured: item.isFeatured };
    item.isFeatured = isFeatured;
    await item.save();

    await createAuditLog({
      req,
      action: 'admin.item.update_feature',
      targetType: 'Item',
      targetId: item._id,
      before,
      after: { isFeatured: item.isFeatured }
    });

    res.status(200).json({ message: 'Item feature updated', item });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// GET /api/admin/item-reports
exports.getItemReports = async (req, res) => {
  try {
    const page = parsePositiveInt(req.query.page, 1, 10000);
    const limit = parsePositiveInt(req.query.limit, 20);
    const skip = (page - 1) * limit;
    const filter = {};

    if (req.query.status) {
      if (!Object.values(ItemReportStatus).includes(req.query.status)) {
        return res.status(400).json({ message: 'Trang thai report khong hop le' });
      }
      filter.status = req.query.status;
    }

    const [reports, total] = await Promise.all([
      ItemReport.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('reporterId', 'fullName email phoneNumber trustScore isBanned')
        .populate('resolvedBy', 'fullName email')
        .populate({
          path: 'itemId',
          populate: { path: 'ownerId', select: 'fullName email phoneNumber trustScore isBanned' }
        }),
      ItemReport.countDocuments(filter)
    ]);

    res.status(200).json({
      reports,
      pagination: {
        currentPage: page,
        limitPerPage: limit,
        totalItems: total,
        totalPages: Math.ceil(total / limit),
        hasMore: page * limit < total
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

// PATCH /api/admin/item-reports/:reportId/resolve
exports.resolveItemReport = async (req, res) => {
  const { action, resolutionNote = '' } = req.body;

  try {
    if (!isObjectId(req.params.reportId)) {
      return res.status(400).json({ message: 'Report ID khong hop le' });
    }

    if (!Object.values(ItemReportAction).includes(action)) {
      return res.status(400).json({ message: 'Action xu ly report khong hop le' });
    }

    const report = await ItemReport.findById(req.params.reportId);
    if (!report) {
      return res.status(404).json({ message: 'Report not found' });
    }

    if (report.status === ItemReportStatus.RESOLVED) {
      return res.status(400).json({ message: 'Báo cáo này đã được xử lý từ trước.' });
    }

    const item = await Item.findById(report.itemId);
    if (!item) {
      return res.status(404).json({ message: 'Item not found' });
    }

    if (item.ownerId && item.ownerId.equals(req.user._id)) {
      return res.status(403).json({
        code: 'CONFLICT_OF_INTEREST',
        message: 'Không thể tự xử lý báo cáo vi phạm đối với sản phẩm của chính mình.'
      });
    }

    const owner = await User.findById(item.ownerId);
    const before = {
      reportStatus: report.status,
      itemStatus: item.status,
      itemDelistedByAdmin: Boolean(item.delistedByAdmin),
      ownerTrustScore: owner?.trustScore,
      ownerIsBanned: owner?.isBanned
    };

    const delistingActions = [ItemReportAction.HIDE_ITEM, ItemReportAction.DELIST_ITEM, ItemReportAction.BAN_ITEM];
    if (delistingActions.includes(action)) {
      if (item.status !== ItemStatus.DELISTED) {
        const activeRental = await findActiveRentalForItem(item._id);
        if (activeRental) {
          return res.status(400).json({
            message: 'Khong the an hoac go item dang co don thue active',
            activeRental
          });
        }
      }
      item.status = ItemStatus.DELISTED;
      item.markModified('status');
      item.delistedByAdmin = true;
      item.adminDelistReason = (typeof resolutionNote === 'string' && resolutionNote.trim())
        ? resolutionNote.trim().slice(0, 500)
        : `Admin resolved item report (${action})`;
      await item.save();
    }

    report.status = ItemReportStatus.RESOLVED;
    report.action = action;
    report.resolutionNote = resolutionNote;
    report.resolvedBy = req.user._id;
    report.resolvedAt = new Date();
    await report.save();

    const updatedOwner = owner
      ? await recalculateUserTrustScore(owner._id)
      : null;

    await createAuditLog({
      req,
      action: 'admin.item_report.resolve',
      targetType: 'ItemReport',
      targetId: report._id,
      before,
      after: {
        reportStatus: report.status,
        action: report.action,
        itemStatus: item.status,
        itemDelistedByAdmin: Boolean(item.delistedByAdmin),
        ownerTrustScore: updatedOwner?.trustScore,
        ownerIsBanned: owner?.isBanned
      },
      reason: resolutionNote,
      metadata: { itemId: item._id }
    });

    res.status(200).json({ message: 'Item report resolved', report, owner: updatedOwner });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};
