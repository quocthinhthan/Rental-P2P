const jwt = require('jsonwebtoken');
const User = require('../models/User.model');
const {
  ROLES,
  PERMISSIONS,
  hasPermission,
  hasAnyPermission,
  isStaffRole
} = require('../constants/rbac.constant');

// Middleware_bảo_vệ_các_route
const protect = async (req, res, next) => {
  let token;

  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      token = req.headers.authorization.split(' ')[1];
      const decoded = jwt.verify(token, process.env.JWT_SECRET);

      // Reject scoped single-purpose tokens (e.g. eKYC mobile session tokens)
      if (!decoded || !decoded.id || decoded.purpose) {
        return res.status(401).json({ message: 'Unauthorized, invalid token scope' });
      }
      
      const user = await User.findById(decoded.id).select('-password -resetPasswordToken -resetPasswordExpire');

      if (!user) {
        return res.status(401).json({ message: 'Tài khoản không tồn tại' });
      }

      // KIỂM TRA BỊ BAN VĨNH VIỄN
      if (user.isBanned) {
        return res.status(403).json({ 
          message: 'Tài khoản của bạn đã bị khóa vĩnh viễn do vi phạm nghiêm trọng chính sách của chúng tôi.' 
        });
      }

      // KIỂM TRA ĐANG TRONG THỜI GIAN ĐÌNH CHỈ
      if (user.suspendedUntil && new Date() < new Date(user.suspendedUntil)) {
        const unlockDate = new Date(user.suspendedUntil).toLocaleDateString('vi-VN');
        return res.status(403).json({ 
          message: `Tài khoản của bạn hiện đang bị đình chỉ. Bạn sẽ có thể truy cập lại vào ngày ${unlockDate}.` 
        });
      }

      req.user = user;
      next(); 
    } catch (error) {
      console.error(error);
      return res.status(401).json({ message: 'Unauthorized, token failed' });
    }
  }

  if (!token) {
    return res.status(401).json({ message: 'Unauthorized, no token' });
  }
};

// Middleware kiểm tra quyền Admin (giữ tương thích ngược cho caller cũ)
const admin = (req, res, next) => {
  if (req.user && (req.user.role === ROLES.ADMIN || req.user.role === ROLES.SUPER_ADMIN)) {
    next();
  } else {
    res.status(403).json({
      code: 'FORBIDDEN_ROLE',
      message: 'Forbidden: Admin role required'
    });
  }
};

// Middleware kiểm tra theo Permission cụ thể (RBAC)
const requirePermission = (...requiredPermissions) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  const missing = requiredPermissions.find((permission) => !hasPermission(req.user, permission));
  if (!missing) {
    return next();
  }

  if (missing === PERMISSIONS.P2P_TRANSACT && isStaffRole(req.user)) {
    return res.status(403).json({
      code: 'STAFF_P2P_FORBIDDEN',
      message: 'Tài khoản quản trị nội bộ không được phép tham gia giao dịch P2P. Vui lòng sử dụng tài khoản người dùng riêng.'
    });
  }

  return res.status(403).json({
    code: 'FORBIDDEN_PERMISSION',
    permission: missing,
    message: 'Forbidden: Bạn không có quyền thực hiện thao tác này.'
  });
};

const requireAnyPermission = (...permissions) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  if (hasAnyPermission(req.user, permissions)) {
    return next();
  }

  return res.status(403).json({
    code: 'FORBIDDEN_PERMISSION',
    message: 'Forbidden: Bạn không có quyền thực hiện thao tác này.'
  });
};

const requireRole = (...allowedRoles) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  if (allowedRoles.includes(req.user.role)) {
    return next();
  }

  return res.status(403).json({
    code: 'FORBIDDEN_ROLE',
    message: 'Forbidden: Vai trò của bạn không được phép thực hiện thao tác này.'
  });
};

const requireP2PUser = requirePermission(PERMISSIONS.P2P_TRANSACT);

// Middleware kiểm tra xem user đã eKYC chưa (Có tick xanh và giấy tờ còn hiệu lực)
const checkVerified = (req, res, next) => {
  if (req.user && req.user.ekycStatus === 'verified') {
    if (req.user.ekycExpiresAt && new Date() > new Date(req.user.ekycExpiresAt)) {
      return res.status(403).json({
        code: 'EKYC_EXPIRED',
        message: 'Forbidden: Giấy tờ tùy thân (CCCD) đã hết hạn hiệu lực. Vui lòng xác thực danh tính (eKYC) lại để sử dụng tính năng này!',
        ekycStatus: 'expired'
      });
    }
    return next(); // Có tick xanh và còn hạn -> Cho qua
  }
  return res.status(403).json({ 
    code: 'EKYC_REQUIRED',
    message: 'Forbidden: Vui lòng xác thực danh tính (eKYC) để sử dụng tính năng này!',
    ekycStatus: req.user ? req.user.ekycStatus : 'unknown'
  });
};

module.exports = {
  protect,
  admin,
  checkVerified,
  requirePermission,
  requireAnyPermission,
  requireRole,
  requireP2PUser
};