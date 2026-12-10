const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const {
  searchItems,
  createItem,
  updateItem,
  deleteItem,
  checkOwner,
  getCategories,
  getBestsellerItems,
  suggestPrice,
  reportItem,
  addBlockedDates,
  removeBlockedDates
} = require('../controllers/items.controller');

// ĐẶT TRÊN CÙNG ĐỂ KHÔNG BỊ NHẦM VỚI CÁC ROUTE KHÁC
router.get('/categories', getCategories);
router.get('/bestsellers', getBestsellerItems);

const { protect, checkVerified, requireP2PUser } = require('../middleware/auth.middleware');
const { aiLimiter } = require('../middleware/rateLimit.middleware');

router.post('/suggest-price', aiLimiter, protect, requireP2PUser, suggestPrice);

// POST /api/items/:id/report
router.post('/:id/report', protect, requireP2PUser, reportItem);

// /api/items
router.route('/')
  .get(searchItems) 
  .post(protect, requireP2PUser, checkVerified, createItem);

// /api/items/:id
router.route('/:id')
  // PUT và DELETE yêu cầu:
  // 1. Đã login (protect) + tài khoản P2P (requireP2PUser)
  // 2. Phải là chủ sở hữu (checkOwner)
  .put(protect, requireP2PUser, checkOwner, updateItem)
  .delete(protect, requireP2PUser, checkOwner, deleteItem);

// Owner-only: blocked-date calendar management
// POST   /api/items/:id/blocked-dates          — add a new block
// DELETE /api/items/:id/blocked-dates/:blockId  — remove a specific block
router.post('/:id/blocked-dates',           protect, requireP2PUser, checkOwner, addBlockedDates);
router.delete('/:id/blocked-dates/:blockId', protect, requireP2PUser, checkOwner, removeBlockedDates);

module.exports = router;
