// backend/routes/disputes.routes.js
const express = require('express');
const router = express.Router();
const {
  createDispute,
  getAllDisputes,
  resolveDispute,
  withdrawDispute,
  escalateDispute
} = require('../controllers/disputes.controller');
const { protect, requirePermission, requireP2PUser } = require('../middleware/auth.middleware');
const { PERMISSIONS } = require('../constants/rbac.constant');

// [USER] Bao cao su co (dong bang don)
router.post('/', protect, requireP2PUser, createDispute);

// [ADMIN] Quan ly tranh chap
router.get('/', protect, requirePermission(PERMISSIONS.DISPUTES_READ), getAllDisputes);
router.patch('/:id/resolve', protect, requirePermission(PERMISSIONS.DISPUTES_RESOLVE), resolveDispute);

router.patch('/:id/withdraw', protect, requireP2PUser, withdrawDispute);
router.patch('/:id/escalate', protect, requireP2PUser, escalateDispute);

module.exports = router;
