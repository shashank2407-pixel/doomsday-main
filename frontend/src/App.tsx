import React, { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { useEventStream } from './hooks/useEventStream';
import { LoginPage } from './pages/LoginPage';
import { ParticipantDashboard } from './pages/ParticipantDashboard';
import { AdminDashboard } from './pages/admin/AdminDashboard';
import { SuperAdminPanel } from './pages/admin/SuperAdminPanel';
import { BlindJudgePortal } from './pages/judge/BlindJudgePortal';
import { ProjectorDisplay } from './pages/display/ProjectorDisplay';

const ProtectedRoute: React.FC<{
  allowedRoles: Array<'TEAM' | 'JUDGE' | 'ADMIN' | 'SUPER_ADMIN'>;
  children: React.ReactElement;
}> = ({ allowedRoles, children }) => {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="command-grid-bg flex min-h-screen flex-col items-center justify-center gap-4 text-slate-100">
        <img src="/brand/avengers-a-steel.webp" alt="" className="h-14 w-auto animate-pulse" />
        <p className="font-mono text-xs uppercase tracking-[0.25em] text-avengergold">Verifying Stark Clearance...</p>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  if (!allowedRoles.includes(user.role)) return <Navigate to="/login" replace />;
  return children;
};

const RouteTitleSync: React.FC = () => {
  const { pathname } = useLocation();
  useEffect(() => {
    const titles: Record<string, string> = {
      '/login': 'AVENGERS: DOOMSDAY | AI CLUB',
      '/app': 'COMMAND CONSOLE — AVENGERS: DOOMSDAY | AI CLUB',
      '/display': 'LIVE ARENA DISPLAY — AVENGERS: DOOMSDAY | AI CLUB',
      '/judge': 'EVALUATION PORTAL — AVENGERS: DOOMSDAY | AI CLUB',
      '/admin': 'EVENT COMMAND — AVENGERS: DOOMSDAY | AI CLUB',
      '/super-admin': 'DIRECTOR OVERRIDE — AVENGERS: DOOMSDAY | AI CLUB',
    };
    document.title = titles[pathname] ?? 'AVENGERS: DOOMSDAY | AI CLUB';
  }, [pathname]);
  return null;
};

const DisplayRoute: React.FC = () => {
  const { snapshot, lastSseEvent } = useEventStream('display');
  return <ProjectorDisplay snapshot={snapshot} lastSseEvent={lastSseEvent} />;
};

const AuthedRoutes: React.FC = () => {
  const { user } = useAuth();
  const { snapshot, connected, lastSseEvent, refresh } = useEventStream('auth', Boolean(user));
  return (
    <>
      <RouteTitleSync />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/display" element={<DisplayRoute />} />
        <Route
          path="/app"
          element={
            <ProtectedRoute allowedRoles={['TEAM']}>
              <ParticipantDashboard snapshot={snapshot} sseConnected={connected} lastSseEvent={lastSseEvent} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/judge"
          element={
            <ProtectedRoute allowedRoles={['JUDGE']}>
              <BlindJudgePortal snapshot={snapshot} sseConnected={connected} lastSseEvent={lastSseEvent} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin"
          element={
            <ProtectedRoute allowedRoles={['ADMIN', 'SUPER_ADMIN']}>
              <AdminDashboard snapshot={snapshot} refreshSnapshot={refresh} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/super-admin"
          element={
            <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
              <SuperAdminPanel />
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </>
  );
};

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AuthedRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
