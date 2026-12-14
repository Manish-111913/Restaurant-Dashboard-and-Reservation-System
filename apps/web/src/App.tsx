import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import type { Role } from '@rr/shared';
import { homePathFor, useAuth } from './lib/auth';
import { Loading } from './components/ui';
import { AppLayout } from './components/Layout';
import { LoginPage } from './pages/Login';
import { RegisterPage } from './pages/Register';
import { SetupPage } from './pages/Setup';
import { BookPage } from './pages/customer/Book';
import { MyReservationsPage } from './pages/customer/MyReservations';
import { NotificationsPage } from './pages/Notifications';
import { WaiterTablesPage } from './pages/waiter/WaiterTables';
import { WaiterReservationsPage } from './pages/waiter/WaiterReservations';
import { BillsPage } from './pages/Bills';
import { TablesPage } from './pages/admin/Tables';
import { StaffPage } from './pages/admin/Staff';
import { AdminReservationsPage } from './pages/admin/Reservations';
import { OutboxPage } from './pages/admin/Outbox';
import { SettingsPage } from './pages/admin/Settings';
import { AutomationsPage } from './pages/admin/Automations';
import { WebhooksPage } from './pages/admin/Webhooks';
import { FloorPlanPage } from './pages/FloorPlan';
import { ServicePage } from './pages/waiter/Service';
import { MenuPage } from './pages/admin/Menu';
import { SettingsLayout } from './pages/admin/SettingsLayout';
import { PayPage } from './pages/Pay';

// Charts are the heaviest dependency: load them only when an admin opens the dashboard.
const DashboardPage = lazy(() => import('./pages/admin/Dashboard').then((m) => ({ default: m.DashboardPage })));
const InsightsPage = lazy(() => import('./pages/admin/Insights').then((m) => ({ default: m.InsightsPage })));

/** Client-side guard for navigation only; the server enforces every permission. */
function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Loading label="Restoring session…" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (!roles.includes(user.role)) return <Navigate to={homePathFor(user.role)} replace />;
  return <>{children}</>;
}

function Home() {
  const { user, loading } = useAuth();
  if (loading) return <Loading label="Restoring session…" />;
  return <Navigate to={user ? homePathFor(user.role) : '/login'} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/setup" element={<SetupPage />} />
      {/* Public: opened by scanning a bill's QR code. */}
      <Route path="/pay/:token" element={<PayPage />} />
      <Route element={<AppLayout />}>
        <Route
          path="/book"
          element={
            <RequireRole roles={['CUSTOMER']}>
              <BookPage />
            </RequireRole>
          }
        />
        <Route
          path="/my-reservations"
          element={
            <RequireRole roles={['CUSTOMER']}>
              <MyReservationsPage />
            </RequireRole>
          }
        />
        <Route
          path="/notifications"
          element={
            <RequireRole roles={['CUSTOMER', 'WAITER', 'ADMIN']}>
              <NotificationsPage />
            </RequireRole>
          }
        />

        <Route
          path="/waiter"
          element={
            <RequireRole roles={['WAITER']}>
              <ServicePage />
            </RequireRole>
          }
        />
        <Route
          path="/waiter/tables"
          element={
            <RequireRole roles={['WAITER']}>
              <WaiterTablesPage />
            </RequireRole>
          }
        />
        <Route
          path="/waiter/floor"
          element={
            <RequireRole roles={['WAITER']}>
              <FloorPlanPage />
            </RequireRole>
          }
        />
        <Route
          path="/waiter/reservations"
          element={
            <RequireRole roles={['WAITER']}>
              <WaiterReservationsPage />
            </RequireRole>
          }
        />
        <Route
          path="/waiter/bills"
          element={
            <RequireRole roles={['WAITER']}>
              <BillsPage />
            </RequireRole>
          }
        />

        <Route
          path="/admin"
          element={
            <RequireRole roles={['ADMIN']}>
              <Suspense fallback={<Loading />}>
                <DashboardPage />
              </Suspense>
            </RequireRole>
          }
        />
        <Route
          path="/admin/floor"
          element={
            <RequireRole roles={['ADMIN']}>
              <FloorPlanPage />
            </RequireRole>
          }
        />
        <Route
          path="/admin/insights"
          element={
            <RequireRole roles={['ADMIN']}>
              <Suspense fallback={<Loading />}>
                <InsightsPage />
              </Suspense>
            </RequireRole>
          }
        />
        <Route
          path="/admin/tables"
          element={
            <RequireRole roles={['ADMIN']}>
              <TablesPage />
            </RequireRole>
          }
        />
        <Route
          path="/admin/staff"
          element={
            <RequireRole roles={['ADMIN']}>
              <StaffPage />
            </RequireRole>
          }
        />
        <Route
          path="/admin/reservations"
          element={
            <RequireRole roles={['ADMIN']}>
              <AdminReservationsPage />
            </RequireRole>
          }
        />
        <Route
          path="/admin/bills"
          element={
            <RequireRole roles={['ADMIN']}>
              <BillsPage />
            </RequireRole>
          }
        />
        <Route
          path="/admin/menu"
          element={
            <RequireRole roles={['ADMIN']}>
              <MenuPage />
            </RequireRole>
          }
        />
        <Route
          path="/admin/settings"
          element={
            <RequireRole roles={['ADMIN']}>
              <SettingsLayout />
            </RequireRole>
          }
        >
          <Route index element={<SettingsPage />} />
          <Route path="automations" element={<AutomationsPage />} />
          <Route path="webhooks" element={<WebhooksPage />} />
          <Route path="email" element={<OutboxPage />} />
        </Route>
        {/* Old addresses of the technical pages, now under Settings › Advanced. */}
        <Route path="/admin/automations" element={<Navigate to="/admin/settings/automations" replace />} />
        <Route path="/admin/webhooks" element={<Navigate to="/admin/settings/webhooks" replace />} />
        <Route path="/admin/outbox" element={<Navigate to="/admin/settings/email" replace />} />
      </Route>
      <Route path="*" element={<Home />} />
    </Routes>
  );
}
