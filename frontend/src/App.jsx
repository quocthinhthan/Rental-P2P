import React, { useEffect, useState } from 'react';
import { Routes, Route, useLocation } from 'react-router-dom';
import './App.css'; 

// Import components
import Header from './components/Layout/Header';
import Footer from './components/Layout/Footer';
import GlobalSpinner from './components/Common/GlobalSpinner';
import LocationPickerHost from './components/Common/LocationPickerHost';
import HomePage from './pages/HomePage';
import ShopPage from './pages/ShopPage';
import ItemDetailPage from './pages/ItemDetailPage';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import AccountPage from './pages/AccountPage';
import MyRentalsPage from './pages/MyRentalsPage';
import RentalDetailPage from './pages/RentalDetailPage';
import PostItemPage from './pages/PostItemPage';
import ContactPage from './pages/ContactPage';
import NotFoundPage from './pages/NotFoundPage';
import VNPayReturnPage from './pages/VNPayReturnPage';
import PublicUserProfilePage from './pages/PublicUserProfilePage';
import FavoritesPage from './pages/FavoritesPage';
import FinancialDashboardPage from './pages/FinancialDashboardPage';
import ProtectedRoute, { AdminRoute } from './components/Auth/ProtectedRoute'; // <-- 1. IMPORT
import { PERMISSIONS } from './utils/rbac';
import HelpWidget from './components/help/HelpWidget';
import HelpCenterPage from './pages/HelpCenterPage';
import FAQPage from './pages/FAQPage';
import AboutPage from './pages/AboutPage';
import AdminDisputesPage from './pages/AdminDisputesPage';
import AdminDisputeDetailPage from './pages/AdminDisputeDetailPage';
import AdminDashboardPage from './pages/AdminDashboardPage';
import AdminItemsPage from './pages/AdminItemsPage';
import AdminItemDetailPage from './pages/AdminItemDetailPage';
import AdminItemReportsPage from './pages/AdminItemReportsPage';
import AdminUsersPage from './pages/AdminUsersPage';
import MobileEkycPage from './pages/MobileEkycPage';

function ScrollToTop() {
  const { pathname, search } = useLocation();

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [pathname, search]);

  return null;
}

function App() {
  const location = useLocation();
  const isStandaloneEkyc = location.pathname === '/verify-identity';
  const [showBackToTop, setShowBackToTop] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setShowBackToTop(window.scrollY > 240);
    };
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  return (
    <>
      <GlobalSpinner />
      {!isStandaloneEkyc && <LocationPickerHost />}
      <ScrollToTop />
      {!isStandaloneEkyc && <Header />}
      <Routes>
        {/* Routes công khai */}
        <Route path="/" element={<HomePage />} />
        <Route path="/shop" element={<ShopPage />} />
        <Route path="/items/:itemId" element={<ItemDetailPage />} />
        <Route path="/users/:userId/profile" element={<PublicUserProfilePage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password/:token" element={<ResetPasswordPage />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route path="/help" element={<HelpCenterPage />} />
        <Route path="/faq" element={<FAQPage />} />
        <Route path="/about" element={<AboutPage />} />
        <Route path="/vnpay-return" element={<VNPayReturnPage />} />
        <Route path="/verify-identity" element={<MobileEkycPage />} />
        <Route path="*" element={<NotFoundPage />} />

        {/* 2. Cấu hình Routes cần bảo vệ */}
        <Route element={<ProtectedRoute />}>
          <Route path="/account" element={<AccountPage />} />
          {/* Thêm bất kỳ route nào chỉ cần login vào đây */}
        </Route>

        {/* Routes giao dịch P2P (chỉ dành cho tài khoản user có quyền p2p:transact) */}
        <Route element={<ProtectedRoute requiredPermission={PERMISSIONS.P2P_TRANSACT} />}>
          <Route path="/my-rentals" element={<MyRentalsPage />} />
          <Route path="/my-rentals/:rentalId" element={<RentalDetailPage />} />
          <Route path="/favorites" element={<FavoritesPage />} />
          <Route path="/financial-dashboard" element={<FinancialDashboardPage />} />
          <Route path="/post-item" element={<PostItemPage />} />
          <Route path="/edit-item/:itemId" element={<PostItemPage />} />
        </Route>

        {/* 3. Cấu hình Routes Quản trị (RBAC theo từng permission) */}
        <Route element={<AdminRoute requiredPermission={PERMISSIONS.DASHBOARD_READ} />}>
          <Route path="/admin/dashboard" element={<AdminDashboardPage />} />
        </Route>
        <Route element={<AdminRoute requiredPermission={PERMISSIONS.USERS_READ_BASIC} />}>
          <Route path="/admin/users" element={<AdminUsersPage />} />
        </Route>
        <Route element={<AdminRoute requiredPermission={PERMISSIONS.ITEMS_READ_ALL} />}>
          <Route path="/admin/items" element={<AdminItemsPage />} />
          <Route path="/admin/items/:id" element={<AdminItemDetailPage />} />
        </Route>
        <Route element={<AdminRoute requiredPermission={PERMISSIONS.ITEM_REPORTS_READ} />}>
          <Route path="/admin/item-reports" element={<AdminItemReportsPage />} />
        </Route>
        <Route element={<AdminRoute requiredPermission={PERMISSIONS.DISPUTES_READ} />}>
          <Route path="/admin/disputes" element={<AdminDisputesPage />} />
          <Route path="/admin/disputes/:disputeId" element={<AdminDisputeDetailPage />} />
        </Route>
      </Routes>
      {!isStandaloneEkyc && <Footer />}

      {/* Back to Top button (từ template) */}
      {!isStandaloneEkyc && showBackToTop && (
        <button
          type="button"
          className="btn btn-primary btn-lg-square back-to-top"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          aria-label="Back to top"
        >
          <i className="fa fa-arrow-up"></i>
        </button>
      )}

      {/* Help Center Widget — floating FAQ/guide panel */}
      {!isStandaloneEkyc && <HelpWidget />}
    </>
  );
}

export default App;
