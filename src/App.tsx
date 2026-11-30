import { MotionConfig } from 'motion/react';
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { RecoveryKeyModal } from './components/RecoveryKeyModal';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { AdminPage } from './pages/AdminPage';
import { AuthPage } from './pages/AuthPage';
import { FormattingPage } from './pages/FormattingPage';
import { HomePage } from './pages/HomePage';
import { NoteDetailPage } from './pages/NoteDetailPage';
import { NotesPage } from './pages/NotesPage';
import { PrivacyPage } from './pages/PrivacyPage';
import { QuizRunnerPage } from './pages/QuizRunnerPage';
import { QuizzesPage } from './pages/QuizzesPage';
import { SettingsPage } from './pages/SettingsPage';
import { SchoolAssignmentsPage } from './features/school/pages/SchoolAssignmentsPage';
import { SchoolCourseDetailPage } from './features/school/pages/SchoolCourseDetailPage';
import { SchoolCoursesPage } from './features/school/pages/SchoolCoursesPage';
import { SchoolHomePage } from './features/school/pages/SchoolHomePage';

function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
      <div className="text-sm font-medium">Loading your workspace…</div>
    </div>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, recoveryNotice } = useAuth();

  if (loading) {
    return <LoadingScreen />;
  }

  if (!user && !recoveryNotice) {
    return <Navigate to="/login" replace />;
  }

  return <AppShell>{children}</AppShell>;
}

function GuestOnlyRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, recoveryNotice } = useAuth();

  if (loading) {
    return <LoadingScreen />;
  }

  // Keep modal visible until user explicitly acknowledges their one-time recovery key
  if (user && !recoveryNotice) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}

function AppRoutes() {
  const { recoveryNotice, acknowledgeRecoveryKey } = useAuth();
  const navigate = useNavigate();

  const handleAcknowledgeRecovery = () => {
    const reason = recoveryNotice?.reason;
    acknowledgeRecoveryKey();
    if (reason === 'recovery') {
      navigate('/login', { replace: true });
    } else if (reason !== 'rotation') {
      navigate('/', { replace: true });
    }
  };

  return (
    <>
      {recoveryNotice ? (
        <RecoveryKeyModal
          notice={recoveryNotice}
          onAcknowledge={handleAcknowledgeRecovery}
        />
      ) : null}

      <Routes>
        <Route
          path="/login"
          element={
            <GuestOnlyRoute>
              <AuthPage mode="login" />
            </GuestOnlyRoute>
          }
        />
        <Route
          path="/register"
          element={
            <GuestOnlyRoute>
              <AuthPage mode="register" />
            </GuestOnlyRoute>
          }
        />
        <Route
          path="/recover"
          element={
            <GuestOnlyRoute>
              <AuthPage mode="recover" />
            </GuestOnlyRoute>
          }
        />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/admin" element={<AdminPage />} />

        <Route
          path="/"
          element={
            <ProtectedRoute>
              <HomePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/formatting"
          element={
            <ProtectedRoute>
              <FormattingPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/notes"
          element={
            <ProtectedRoute>
              <NotesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/notes/:noteId"
          element={
            <ProtectedRoute>
              <NoteDetailPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/quizzes"
          element={
            <ProtectedRoute>
              <QuizzesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/quizzes/:quizId"
          element={
            <ProtectedRoute>
              <QuizRunnerPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/school"
          element={
            <ProtectedRoute>
              <SchoolHomePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/school/courses"
          element={
            <ProtectedRoute>
              <SchoolCoursesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/school/courses/:courseId"
          element={
            <ProtectedRoute>
              <SchoolCourseDetailPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/school/assignments"
          element={
            <ProtectedRoute>
              <SchoolAssignmentsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/settings"
          element={
            <ProtectedRoute>
              <SettingsPage />
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ThemeProvider>
        <AuthProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </AuthProvider>
      </ThemeProvider>
    </MotionConfig>
  );
}
