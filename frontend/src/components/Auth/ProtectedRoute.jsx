import React from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import {
  ADMIN_PANEL_PERMISSIONS,
  PERMISSIONS,
  hasAnyPermission,
  hasPermission,
  isStaffUser,
} from '../../utils/rbac';


function ProtectedRoute({
  requireAdmin = false,
  allowedRoles = null,
  requiredPermission = null,
  requiredAnyPermissions = null,
}) {
  const { isLoggedIn, user, loading } = useAuth();

  if (loading) {
    // Nếu đang trong quá trình kiểm tra token (tải lại trang)
    // Hiển thị spinner thay vì trang
    return <div className="container py-5 text-center">Loading...</div>;
  }

  if (!isLoggedIn) {
    // Nếu không đăng nhập, chuyển hướng (Navigate) về trang login
    return <Navigate to="/login" replace />;
  }

  const unauthorizedRedirect = (
    isStaffUser(user) && hasPermission(user, PERMISSIONS.DASHBOARD_READ)
      ? '/admin/dashboard'
      : '/'
  );

  if (requireAdmin && !hasAnyPermission(user, ADMIN_PANEL_PERMISSIONS)) {
    return <Navigate to={unauthorizedRedirect} replace />;
  }

  if (Array.isArray(allowedRoles) && allowedRoles.length > 0 && !allowedRoles.includes(user?.role)) {
    return <Navigate to={unauthorizedRedirect} replace />;
  }

  if (requiredPermission && !hasPermission(user, requiredPermission)) {
    return <Navigate to={unauthorizedRedirect} replace />;
  }

  if (
    Array.isArray(requiredAnyPermissions) &&
    requiredAnyPermissions.length > 0 &&
    !hasAnyPermission(user, requiredAnyPermissions)
  ) {
    return <Navigate to={unauthorizedRedirect} replace />;
  }

  // Nếu đủ quyền truy cập, hiển thị component con
  return <Outlet />;
}

export function AdminRoute({
  requiredPermission = null,
  requiredAnyPermissions = ADMIN_PANEL_PERMISSIONS,
  allowedRoles = null,
}) {
  return (
    <ProtectedRoute
      requireAdmin
      requiredPermission={requiredPermission}
      requiredAnyPermissions={requiredAnyPermissions}
      allowedRoles={allowedRoles}
    />
  );
}

export default ProtectedRoute;