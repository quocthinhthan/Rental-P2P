import React from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { PERMISSIONS } from '../../utils/rbac';
import '../../styles/AdminHero.css';

export default function AdminNav() {
  const { user, hasPermission } = useAuth();
  const canReadAuditLogs = hasPermission(user, PERMISSIONS.AUDIT_LOGS_READ);

  const links = [
    {
      to: '/admin/dashboard',
      icon: 'fas fa-chart-line',
      label: 'Tổng quan',
      permission: PERMISSIONS.DASHBOARD_READ,
    },
    {
      to: '/admin/users',
      icon: 'fas fa-users',
      label: canReadAuditLogs ? 'Người dùng & Nhật ký' : 'Người dùng',
      permission: PERMISSIONS.USERS_READ_BASIC,
    },
    {
      to: '/admin/items',
      icon: 'fas fa-boxes',
      label: 'Sản phẩm',
      permission: PERMISSIONS.ITEMS_READ_ALL,
    },
    {
      to: '/admin/item-reports',
      icon: 'fas fa-flag',
      label: 'Báo cáo sản phẩm',
      permission: PERMISSIONS.ITEM_REPORTS_READ,
    },
    {
      to: '/admin/disputes',
      icon: 'fas fa-gavel',
      label: 'Tranh chấp',
      permission: PERMISSIONS.DISPUTES_READ,
    },
  ].filter((link) => hasPermission(user, link.permission));

  return (
    <nav className="admin-section-nav" aria-label="Điều hướng admin">
      {links.map((link) => (
        <NavLink
          key={link.to}
          to={link.to}
          className={({ isActive }) => `admin-section-nav-link${isActive ? ' is-active' : ''}`}
        >
          <i className={link.icon}></i>
          <span>{link.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
