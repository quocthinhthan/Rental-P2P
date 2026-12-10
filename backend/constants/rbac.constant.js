const ROLES = Object.freeze({
  USER: 'user',
  MODERATOR: 'moderator',
  ADMIN: 'admin',
  SUPER_ADMIN: 'super_admin'
});

const ROLE_VALUES = Object.freeze(Object.values(ROLES));

const STAFF_ROLES = Object.freeze([
  ROLES.MODERATOR,
  ROLES.ADMIN,
  ROLES.SUPER_ADMIN
]);

const ROLE_LEVELS = Object.freeze({
  [ROLES.USER]: 0,
  [ROLES.MODERATOR]: 10,
  [ROLES.ADMIN]: 20,
  [ROLES.SUPER_ADMIN]: 30
});

const PERMISSIONS = Object.freeze({
  P2P_TRANSACT: 'p2p:transact',
  DASHBOARD_READ: 'dashboard:read',
  ITEMS_READ_ALL: 'items:read_all',
  ITEMS_MODERATE: 'items:moderate',
  ITEM_REPORTS_READ: 'item_reports:read',
  ITEM_REPORTS_RESOLVE: 'item_reports:resolve',
  USERS_READ_BASIC: 'users:read_basic',
  USERS_EKYC_READ: 'users:ekyc_read',
  USERS_MODERATE: 'users:moderate',
  USERS_EKYC_REVOKE: 'users:ekyc_revoke',
  DISPUTES_READ: 'disputes:read',
  DISPUTES_RESOLVE: 'disputes:resolve',
  RENTALS_READ_ANY: 'rentals:read_any',
  RENTALS_CANCEL_ANY: 'rentals:cancel_any',
  AUDIT_LOGS_READ: 'audit_logs:read',
  MEDIA_DELETE_ANY: 'media:delete_any',
  ROLES_MANAGE: 'roles:manage'
});

const MODERATOR_PERMISSIONS = Object.freeze([
  PERMISSIONS.DASHBOARD_READ,
  PERMISSIONS.ITEMS_READ_ALL,
  PERMISSIONS.ITEMS_MODERATE,
  PERMISSIONS.ITEM_REPORTS_READ,
  PERMISSIONS.ITEM_REPORTS_RESOLVE,
  PERMISSIONS.USERS_READ_BASIC
]);

const ADMIN_PERMISSIONS = Object.freeze([
  ...MODERATOR_PERMISSIONS,
  PERMISSIONS.USERS_EKYC_READ,
  PERMISSIONS.USERS_MODERATE,
  PERMISSIONS.USERS_EKYC_REVOKE,
  PERMISSIONS.DISPUTES_READ,
  PERMISSIONS.DISPUTES_RESOLVE,
  PERMISSIONS.RENTALS_READ_ANY,
  PERMISSIONS.RENTALS_CANCEL_ANY,
  PERMISSIONS.AUDIT_LOGS_READ,
  PERMISSIONS.MEDIA_DELETE_ANY
]);

const SUPER_ADMIN_PERMISSIONS = Object.freeze([
  ...ADMIN_PERMISSIONS,
  PERMISSIONS.ROLES_MANAGE
]);

const ROLE_PERMISSIONS = Object.freeze({
  [ROLES.USER]: Object.freeze([PERMISSIONS.P2P_TRANSACT]),
  [ROLES.MODERATOR]: MODERATOR_PERMISSIONS,
  [ROLES.ADMIN]: ADMIN_PERMISSIONS,
  [ROLES.SUPER_ADMIN]: SUPER_ADMIN_PERMISSIONS
});

const resolveRole = (userOrRole) => {
  if (!userOrRole) return '';
  if (typeof userOrRole === 'string') return userOrRole;
  return typeof userOrRole.role === 'string' ? userOrRole.role : '';
};

const isValidRole = (role) => ROLE_VALUES.includes(role);

const isStaffRole = (userOrRole) => STAFF_ROLES.includes(resolveRole(userOrRole));

const getRoleLevel = (userOrRole) => {
  const role = resolveRole(userOrRole);
  return Object.prototype.hasOwnProperty.call(ROLE_LEVELS, role) ? ROLE_LEVELS[role] : -1;
};

const getPermissionsForRole = (userOrRole) => {
  const role = resolveRole(userOrRole);
  const perms = ROLE_PERMISSIONS[role];
  return perms ? [...perms] : [];
};

const hasPermission = (userOrRole, permission) => {
  if (!permission) return false;
  const role = resolveRole(userOrRole);
  const perms = ROLE_PERMISSIONS[role];
  return Boolean(perms && perms.includes(permission));
};

const hasAnyPermission = (userOrRole, permissions = []) => {
  if (!Array.isArray(permissions) || permissions.length === 0) return false;
  return permissions.some((permission) => hasPermission(userOrRole, permission));
};

/**
 * BR-RBAC-03 hierarchy guard:
 * - super_admin can act on user, moderator, admin, and other super_admin
 *   (still subject to anti-self-action & last-super-admin guards).
 * - admin can ONLY moderate/revoke-eKYC on role === 'user'.
 */
const canModerateTargetRole = (actorOrRole, targetOrRole) => {
  const actorRole = resolveRole(actorOrRole);
  const targetRole = resolveRole(targetOrRole);

  if (actorRole === ROLES.SUPER_ADMIN) {
    return isValidRole(targetRole);
  }
  if (actorRole === ROLES.ADMIN) {
    return targetRole === ROLES.USER;
  }
  return false;
};

module.exports = {
  ROLES,
  ROLE_VALUES,
  STAFF_ROLES,
  ROLE_LEVELS,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  isValidRole,
  isStaffRole,
  getRoleLevel,
  getPermissionsForRole,
  hasPermission,
  hasAnyPermission,
  canModerateTargetRole
};
