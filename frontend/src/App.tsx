import React, { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { useEventStream } from './hooks/useEventStream';
import { LoginPage } from './pages/LoginPage';
import { GeminiOnboardingPage } from './pages/onboarding/GeminiOnboardingPage';
import { ParticipantDashboard } from './pages/ParticipantDashboard';
import { AdminDashboard } from './pages/admin/AdminDashboard';
import { SuperAdminPanel } from './pages/admin/SuperAdminPanel';
import { BlindJudgePortal } from './pages/judge/BlindJudgePortal';
import { ProjectorDisplay } from './pages/display/ProjectorDisplay';

const ProtectedRoute: React.FC<{
  allowedRoles: Array<'TEAM' | 'JUDGE' | 'ADMIN' | 'SUPER_ADMIN'>;
  requireOnboarding?: boolean;
  children: React.ReactElement;
}> = ({ allowedRoles, requireOnboarding = true, children }) => {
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
  if (requireOnboarding && user.role === 'TEAM' && !user.apiOnboardingCompleted) {
    return <Navigate to="/onboarding/gemini" replace />;
  }
  return children;
};

const RouteTitleSync: React.FC = () => {
  const { pathname } = useLocation();
  useEffect(() => {
    const titles: Record<string, string> = {
        '/login': 'AVENGERS: DOOMSDAY | AI CLUB',
        '/onboarding/gemini': 'POWER UP ACCESS — AVENGERS: DOOMSDAY | AI CLUB',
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
  const canStreamAuthEvents = Boolean(user && (user.role !== 'TEAM' || user.apiOnboardingCompleted));
  const { snapshot, connected, lastSseEvent, refresh } = useEventStream('auth', canStreamAuthEvents);
  return (
    <>
      <RouteTitleSync />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/display" element={<DisplayRoute />} />
        <Route
          path="/onboarding/gemini"
          element={
            <ProtectedRoute allowedRoles={['TEAM']} requireOnboarding={false}>
              <GeminiOnboardingPage />
            </ProtectedRoute>
          }
        />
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

class PortalErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected portal rendering error.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="command-grid-bg flex min-h-screen items-center justify-center p-6 text-slate-100">
          <div className="command-surface max-w-md rounded-2xl border border-crimson p-6 text-center space-y-4">
            <h1 className="font-display text-2xl font-extrabold uppercase text-crimson">Telemetry Recovering</h1>
            <p className="text-sm text-slate-200">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-avengergold px-5 py-2.5 font-mono text-xs font-bold uppercase text-[#04060B] hover:bg-[#ffd04d]"
            >
              Reload Console Safely
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  return (
    <BrowserRouter>
      <PortalErrorBoundary>
        <AuthProvider>
          <AuthedRoutes />
        </AuthProvider>
      </PortalErrorBoundary>
    </BrowserRouter>
  );
}

export default App;
