export const ROLES = Object.freeze({
  USER: 'user',
  MODERATOR: 'moderator',
  ADMIN: 'admin',
  SUPER_ADMIN: 'super_admin',
});

export const ROLE_VALUES = Object.freeze(Object.values(ROLES));

export const STAFF_ROLES = Object.freeze([
  ROLES.MODERATOR,
  ROLES.ADMIN,
  ROLES.SUPER_ADMIN,
]);

export const ROLE_LEVELS = Object.freeze({
  [ROLES.USER]: 0,
  [ROLES.MODERATOR]: 10,
  [ROLES.ADMIN]: 20,
  [ROLES.SUPER_ADMIN]: 30,
});

export const ROLE_LABELS = Object.freeze({
  [ROLES.USER]: 'Người dùng',
  [ROLES.MODERATOR]: 'Moderator',
  [ROLES.ADMIN]: 'Admin',
  [ROLES.SUPER_ADMIN]: 'Super Admin',
});

export const PERMISSIONS = Object.freeze({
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
  ROLES_MANAGE: 'roles:manage',
});

const MODERATOR_PERMISSIONS = Object.freeze([
  PERMISSIONS.DASHBOARD_READ,
  PERMISSIONS.ITEMS_READ_ALL,
  PERMISSIONS.ITEMS_MODERATE,
  PERMISSIONS.ITEM_REPORTS_READ,
  PERMISSIONS.ITEM_REPORTS_RESOLVE,
  PERMISSIONS.USERS_READ_BASIC,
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
  PERMISSIONS.MEDIA_DELETE_ANY,
]);

const SUPER_ADMIN_PERMISSIONS = Object.freeze([
  ...ADMIN_PERMISSIONS,
  PERMISSIONS.ROLES_MANAGE,
]);

export const ROLE_PERMISSIONS = Object.freeze({
  [ROLES.USER]: Object.freeze([PERMISSIONS.P2P_TRANSACT]),
  [ROLES.MODERATOR]: MODERATOR_PERMISSIONS,
  [ROLES.ADMIN]: ADMIN_PERMISSIONS,
  [ROLES.SUPER_ADMIN]: SUPER_ADMIN_PERMISSIONS,
});

export const ADMIN_PANEL_PERMISSIONS = Object.freeze([
  PERMISSIONS.DASHBOARD_READ,
  PERMISSIONS.ITEMS_READ_ALL,
  PERMISSIONS.ITEM_REPORTS_READ,
  PERMISSIONS.USERS_READ_BASIC,
  PERMISSIONS.DISPUTES_READ,
  PERMISSIONS.AUDIT_LOGS_READ,
  PERMISSIONS.ROLES_MANAGE,
]);

const resolveRole = (userOrRole) => {
  if (!userOrRole) return '';
  if (typeof userOrRole === 'string') return userOrRole;
  return typeof userOrRole.role === 'string' ? userOrRole.role : '';
};

export const getPermissions = (user) => {
  if (!user) return [];
  if (Array.isArray(user.permissions)) {
    return [...user.permissions];
  }
  const role = resolveRole(user);
  const fallback = ROLE_PERMISSIONS[role];
  return fallback ? [...fallback] : [];
};

export const hasPermission = (user, permission) => {
  if (!user || !permission) return false;
  return getPermissions(user).includes(permission);
};

export const hasAnyPermission = (user, permissions = []) => {
  if (!user || !Array.isArray(permissions) || permissions.length === 0) return false;
  const userPermissions = getPermissions(user);
  return permissions.some((permission) => userPermissions.includes(permission));
};

export const isStaffUser = (user) => STAFF_ROLES.includes(resolveRole(user));

export const canModerateTargetUser = (actor, target) => {
  if (!actor || !target) return false;

  const actorId = actor._id ?? actor.id;
  const targetId = target._id ?? target.id;
  if (actorId && targetId && String(actorId) === String(targetId)) {
    return false;
  }

  const actorRole = resolveRole(actor);
  const targetRole = resolveRole(target);

  if (actorRole === ROLES.SUPER_ADMIN) {
    return ROLE_VALUES.includes(targetRole);
  }
  if (actorRole === ROLES.ADMIN) {
    return targetRole === ROLES.USER;
  }
  return false;
};

export const getDefaultLandingRoute = (user) => (
  isStaffUser(user) ? '/admin/dashboard' : '/'
);
