import { Toaster as Sonner } from "@/components/primitives/sonner";
import { TooltipProvider } from "@/components/primitives/tooltip";
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation } from "react-router-dom";
import { Suspense, useEffect } from "react";
import { lazyPage } from "./lib/lazyRoute";
import { ROUTES } from "./lib/routes";
import { AuthProvider } from "./contexts/AuthContext";
import { LibraryProvider } from "./contexts/LibraryContext";
import { LocaleProvider } from "./contexts/LocaleContext";
import { LoadingScreen } from "./components/states/LoadingScreen";
import { ErrorBoundary } from "./components/states/ErrorBoundary";
import { RequireAuth } from "./components/auth/RequireAuth";
import { AppShell } from "./components/layout/AppShell";
import { PreferencesSync } from "./components/settings/PreferencesSync";

/** Root of every route: scroll reset on page change and the redirect of old snapshot links. */
function RootLayout() {
  const location = useLocation();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  // Snapshot links used to be `/#data=…`; they now live under /snapshot.
  if (location.pathname === ROUTES.dashboard && location.hash.startsWith("#data=")) {
    return <Navigate to={{ pathname: ROUTES.snapshot, search: location.search, hash: location.hash }} replace />;
  }

  return <Outlet />;
}

const router = createBrowserRouter([
  {
    element: <RootLayout />,
    errorElement: <ErrorBoundary />,
    children: [
      // ── Public ──────────────────────────────────────────────────────────
      { path: "/login", lazy: lazyPage(() => import("./pages/LoginPage")) },
      { path: "/register", lazy: lazyPage(() => import("./pages/RegisterPage")) },
      { path: "/setup", lazy: lazyPage(() => import("./pages/SetupPage")) },
      { path: "/reset/:token", lazy: lazyPage(() => import("./pages/ResetPasswordPage")) },
      { path: "/p/:token", lazy: lazyPage(() => import("./pages/PublicSessionPage")) },
      { path: "/a/:token", lazy: lazyPage(() => import("./pages/AgendaSessionPage")) },
      { path: "/snapshot", lazy: lazyPage(() => import("./pages/SnapshotPage")) },

      // ── Login required ──────────────────────────────────────────────────
      {
        // The library belongs to the logged-in person: loaded once per login.
        element: (
          <RequireAuth>
            <LibraryProvider>
              <Outlet />
            </LibraryProvider>
          </RequireAuth>
        ),
        children: [
          // The planner keeps its own full-screen layout.
          { path: "/s/:sessionId", lazy: lazyPage(() => import("./pages/SessionPage")) },
          // Preview of a saved version: a read-only planner of its own (editors; the API decides).
          { path: "/s/:sessionId/versions/:versionId", lazy: lazyPage(() => import("./pages/VersionPreviewPage")) },
          {
            element: <AppShell />,
            children: [
              { path: "/", lazy: lazyPage(() => import("./pages/DashboardPage")) },
              { path: "/settings/:tab?", lazy: lazyPage(() => import("./pages/SettingsPage")) },
              { path: "/join/:token", lazy: lazyPage(() => import("./pages/JoinPage")) },
            ],
          },
        ],
      },

      // ── Login required, without the app frame ─────────────────────────
      // OAuth consent of the AI connection (authorization endpoint). A login
      // that is missing sends the person to /login?next=<path+query> and back.
      {
        element: <RequireAuth />,
        children: [{ path: ROUTES.oauthAuthorize, lazy: lazyPage(() => import("./pages/OAuthAuthorizePage")) }],
      },

      // ── Fallback ────────────────────────────────────────────────────────
      { path: "*", lazy: lazyPage(() => import("./pages/NotFound")) },
    ],
  },
]);

const App = () => (
  <AuthProvider>
    <LocaleProvider>
      <PreferencesSync />
      <TooltipProvider>
        <Sonner />
        <Suspense fallback={<LoadingScreen />}>
          <RouterProvider router={router} />
        </Suspense>
      </TooltipProvider>
    </LocaleProvider>
  </AuthProvider>
);

export default App;
