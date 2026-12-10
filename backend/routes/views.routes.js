const express = require('express');
const router = express.Router();
const { getItemDetailView, getMyRentalsView, getFinancialStatsView } = require('../controllers/views.controller');
const { protect, requireP2PUser } = require('../middleware/auth.middleware');

// spec: /views/item-details/{id} (Không cần login)
router.get('/item-details/:id', getItemDetailView);

// spec: /views/my-rentals (Cần login + tài khoản P2P)
router.get('/my-rentals', protect, requireP2PUser, getMyRentalsView);

// spec: /views/financial-stats (Cần login + tài khoản P2P)
router.get('/financial-stats', protect, requireP2PUser, getFinancialStatsView);

module.exports = router;