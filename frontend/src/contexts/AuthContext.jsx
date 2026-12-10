import React, { createContext, useContext, useEffect, useState } from 'react';
import { api } from '../services/api';
import {
  getPermissions,
  hasPermission as checkPermission,
  hasAnyPermission as checkAnyPermission,
  isStaffUser,
} from '../utils/rbac';

const AuthContext = createContext();
const TOKEN_KEY = 'token';

const getStoredToken = () => localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);

const clearStoredToken = () => {
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
};

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(getStoredToken());
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const checkLoggedInUser = async () => {
      if (token) {
        try {
          api.defaults.headers.common.Authorization = `Bearer ${token}`;
          const response = await api.get('/auth/me');
          setUser(response.data);
        } catch (err) {
          console.error('Token is invalid or expired. Logging out.');
          clearStoredToken();
          setToken(null);
          setUser(null);
          delete api.defaults.headers.common.Authorization;
        }
      }

      setLoading(false);
    };

    checkLoggedInUser();
  }, [token]);

  const loginAction = (userData, userToken, rememberMe = false) => {
    clearStoredToken();

    const storage = rememberMe ? localStorage : sessionStorage;
    storage.setItem(TOKEN_KEY, userToken);

    api.defaults.headers.common.Authorization = `Bearer ${userToken}`;
    setToken(userToken);
    setUser(userData);
  };

  const logoutAction = () => {
    clearStoredToken();
    setToken(null);
    setUser(null);
    delete api.defaults.headers.common.Authorization;
  };

  const updateUser = (userData) => {
    setUser((prev) => (prev && userData ? { ...prev, ...userData } : userData));
  };

  const permissions = getPermissions(user);
  const isStaff = isStaffUser(user);

  const hasPermission = (userOrPermission, maybePermission) => {
    if (maybePermission !== undefined) {
      return checkPermission(userOrPermission, maybePermission);
    }
    return checkPermission(user, userOrPermission);
  };

  const hasAnyPermission = (userOrPermissions, maybePermissions) => {
    if (maybePermissions !== undefined) {
      return checkAnyPermission(userOrPermissions, maybePermissions);
    }
    return checkAnyPermission(user, userOrPermissions);
  };

  const value = {
    user,
    token,
    isLoggedIn: !!user,
    isStaff,
    permissions,
    hasPermission,
    hasAnyPermission,
    loading,
    login: loginAction,
    logout: logoutAction,
    updateUser,
  };

  return (
    <AuthContext.Provider value={value}>
      {!loading && children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  return useContext(AuthContext);
};
