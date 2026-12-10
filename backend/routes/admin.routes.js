// backend/routes/admin.routes.js
const express = require('express');
const router = express.Router();
const {
  getAllUsers,
  updateUserStatus,
  updateUserRole,
  requireUserEkycReverification,
  getAdminUserDetail,
  getAdminAuditLogs,
  updateItemStatus,
  getDashboardOverview,
  getDashboardCharts,
  getTopItems,
  getTopUsers,
  getAdminItems,
  getAdminItemDetail,
  updateItemFeature,
  getItemReports,
  resolveItemReport
} = require('../controllers/admin.controller');
const { protect, requirePermission } = require('../middleware/auth.middleware');
const { PERMISSIONS } = require('../constants/rbac.constant');

// Tất cả các route admin đều cần đăng nhập trước khi kiểm tra permission chi tiết
router.use(protect);

// User management
router.get('/users', requirePermission(PERMISSIONS.USERS_READ_BASIC), getAllUsers);
router.get('/users/:id', requirePermission(PERMISSIONS.USERS_READ_BASIC), getAdminUserDetail);
router.patch('/users/:id/status', requirePermission(PERMISSIONS.USERS_MODERATE), updateUserStatus);
router.patch('/users/:id/role', requirePermission(PERMISSIONS.ROLES_MANAGE), updateUserRole);
router.patch('/users/:id/require-ekyc', requirePermission(PERMISSIONS.USERS_EKYC_REVOKE), requireUserEkycReverification);

// Audit logs
router.get('/audit-logs', requirePermission(PERMISSIONS.AUDIT_LOGS_READ), getAdminAuditLogs);

// Dashboard APIs
router.get('/dashboard/overview', requirePermission(PERMISSIONS.DASHBOARD_READ), getDashboardOverview);
router.get('/dashboard/charts', requirePermission(PERMISSIONS.DASHBOARD_READ), getDashboardCharts);
router.get('/dashboard/top-items', requirePermission(PERMISSIONS.DASHBOARD_READ), getTopItems);
router.get('/dashboard/top-users', requirePermission(PERMISSIONS.DASHBOARD_READ), getTopUsers);

// Item report management
router.get('/item-reports', requirePermission(PERMISSIONS.ITEM_REPORTS_READ), getItemReports);
router.patch('/item-reports/:reportId/resolve', requirePermission(PERMISSIONS.ITEM_REPORTS_RESOLVE), resolveItemReport);

// Admin item management
router.get('/items', requirePermission(PERMISSIONS.ITEMS_READ_ALL), getAdminItems);
router.get('/items/:id', requirePermission(PERMISSIONS.ITEMS_READ_ALL), getAdminItemDetail);
router.patch('/items/:id/status', requirePermission(PERMISSIONS.ITEMS_MODERATE), updateItemStatus);
router.patch('/items/:id/feature', requirePermission(PERMISSIONS.ITEMS_MODERATE), updateItemFeature);

module.exports = router;
