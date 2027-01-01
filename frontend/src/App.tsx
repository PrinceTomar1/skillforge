import { Suspense, useEffect } from "react";
import { Routes, Route, useLocation } from "react-router-dom";
import { ProtectedRoute } from "./components/layout/ProtectedRoute";
import { PageErrorBoundary } from "./components/PageErrorBoundary";
import { PageSpinner } from "./components/ui";
import { useAuth } from "./context/AuthContext";
import { lazyPage } from "./lib/lazyPage";
import type { Role } from "./types";

// The landing page ships in the main bundle so a first visit paints without
// waiting on another request. Every other page is its own chunk, fetched in the
// background once the first page is up (see usePrefetchPages): before this,
// every visitor downloaded all ~800 KB of JavaScript, the 370 KB chart library
// included, before seeing anything.
import LandingPage from "./pages/LandingPage";
const pages = {
  login: () => import("./pages/LoginPage"),
  signup: () => import("./pages/SignupPage"),
  discovery: () => import("./pages/CourseDiscoveryPage"),
  courseDetail: () => import("./pages/CourseDetailPage"),
  notFound: () => import("./pages/NotFoundPage"),
  profile: () => import("./pages/ProfileSettingsPage"),
  studentDashboard: () => import("./pages/student/StudentDashboardPage"),
  coursePlayer: () => import("./pages/student/CoursePlayerPage"),
  quiz: () => import("./pages/student/QuizPage"),
  quizResult: () => import("./pages/student/QuizResultPage"),
  progress: () => import("./pages/student/ProgressDashboardPage"),
  aiTutor: () => import("./pages/student/AITutorPage"),
  studyResources: () => import("./pages/student/StudyResourcesPage"),
  instructorDashboard: () => import("./pages/instructor/InstructorDashboardPage"),
  instructorCourses: () => import("./pages/instructor/InstructorCoursesPage"),
  courseEditor: () => import("./pages/instructor/CourseEditorPage"),
  quizEditor: () => import("./pages/instructor/QuizEditorPage"),
  courseAnalytics: () => import("./pages/instructor/CourseAnalyticsPage"),
};

const LoginPage = lazyPage(pages.login);
const SignupPage = lazyPage(pages.signup);
const CourseDiscoveryPage = lazyPage(pages.discovery);
const CourseDetailPage = lazyPage(pages.courseDetail);
const NotFoundPage = lazyPage(pages.notFound);
const ProfileSettingsPage = lazyPage(pages.profile);

const StudentDashboardPage = lazyPage(pages.studentDashboard);
const CoursePlayerPage = lazyPage(pages.coursePlayer);
const QuizPage = lazyPage(pages.quiz);
const QuizResultPage = lazyPage(pages.quizResult);
const ProgressDashboardPage = lazyPage(pages.progress);
const AITutorPage = lazyPage(pages.aiTutor);
const StudyResourcesPage = lazyPage(pages.studyResources);

const InstructorDashboardPage = lazyPage(pages.instructorDashboard);
const InstructorCoursesPage = lazyPage(pages.instructorCourses);
const CourseEditorPage = lazyPage(pages.courseEditor);
const QuizEditorPage = lazyPage(pages.quizEditor);
const CourseAnalyticsPage = lazyPage(pages.courseAnalytics);

// Protected pages render only after the session check (/api/auth/me), so a
// visitor landing on one would fetch its chunk one round trip later still.
// Start the download for the page in the address bar right away instead, in
// parallel with that check (measured on a throttled network: ~200 ms sooner).
const initialPage: Array<[RegExp, () => Promise<unknown>]> = [
  [/^\/login$/, pages.login],
  [/^\/signup$/, pages.signup],
  [/^\/courses$/, pages.discovery],
  [/^\/courses\/[^/]+$/, pages.courseDetail],
  [/^\/profile$/, pages.profile],
  [/^\/dashboard$/, pages.studentDashboard],
  [/^\/progress$/, pages.progress],
  [/^\/learn\//, pages.coursePlayer],
  [/^\/quiz\/attempts\//, pages.quizResult],
  [/^\/quiz\/[^/]+$/, pages.quiz],
  [/^\/ai-tutor$/, pages.aiTutor],
  [/^\/study-resources$/, pages.studyResources],
  [/^\/instructor$/, pages.instructorDashboard],
  [/^\/instructor\/courses$/, pages.instructorCourses],
  [/^\/instructor\/courses\/[^/]+\/edit$/, pages.courseEditor],
  [/^\/instructor\/courses\/[^/]+\/analytics$/, pages.courseAnalytics],
  [/^\/instructor\/quizzes\//, pages.quizEditor],
];
// A failed early fetch is dealt with when the page renders (see lazyPage).
const ignoreFailure = () => {};
initialPage.find(([pattern]) => pattern.test(window.location.pathname))?.[1]().catch(ignoreFailure);

// Once the first page has settled, fetch the code for the other pages too, so
// moving between pages never waits on a download (on a throttled network a
// first visit to a page otherwise waited ~190 ms for its chunk). The small
// pages are ~45 KB gzipped in all. The chart library (105 KB gzipped) comes
// with the one chart page each role has, so it's fetched only for a signed-in
// user of that role. Nothing is prefetched with Data Saver on.
const chartPages: Record<Role, () => Promise<unknown>> = { STUDENT: pages.progress, INSTRUCTOR: pages.courseAnalytics };
const smallPages = Object.values(pages).filter((load) => !Object.values(chartPages).includes(load));

// Runs `task` once the window has loaded and no resource (script, API response,
// image) has finished for 1.5 s, or after 15 s at most. The load event alone
// is too early: it fires before the page fetches its data, and prefetching
// then slowed the dashboard's first load from ~0.8 s to ~1.4 s on Slow 4G.
function whenSettled(task: () => void) {
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const start = () => {
    let done = false;
    let quiet = setTimeout(run, 1500);
    const cap = setTimeout(run, 15000);
    const observer = new PerformanceObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(run, 1500);
    });
    observer.observe({ type: "resource" });
    function run() {
      if (done) return;
      done = true;
      observer.disconnect();
      clearTimeout(quiet);
      clearTimeout(cap);
      task();
    }
  };
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}

function usePrefetchPages(role: Role | undefined) {
  // Importing a chunk that is already loaded costs nothing, so repeats are
  // harmless. A failed prefetch is dealt with if that page is opened.
  useEffect(() => whenSettled(() => smallPages.forEach((load) => load().catch(ignoreFailure))), []);
  useEffect(() => {
    if (role) whenSettled(() => chartPages[role]().catch(ignoreFailure));
  }, [role]);
}

export default function App() {
  usePrefetchPages(useAuth().user?.role);
  const { pathname } = useLocation();

  // Navigations are transitions in react-router 7, so moving between pages keeps
  // the current page on screen while the next chunk loads; this fallback only
  // shows on the very first load of a lazily loaded page.
  return (
    <PageErrorBoundary resetKey={pathname}>
      <Suspense fallback={<PageSpinner />}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/courses" element={<CourseDiscoveryPage />} />
          <Route path="/courses/:slug" element={<CourseDetailPage />} />

          <Route element={<ProtectedRoute />}>
            <Route path="/profile" element={<ProfileSettingsPage />} />
          </Route>

          <Route element={<ProtectedRoute allow={["STUDENT"]} />}>
            <Route path="/dashboard" element={<StudentDashboardPage />} />
            <Route path="/progress" element={<ProgressDashboardPage />} />
            <Route path="/learn/:slug" element={<CoursePlayerPage />} />
            <Route path="/learn/:slug/lesson/:lessonId" element={<CoursePlayerPage />} />
            <Route path="/quiz/:quizId" element={<QuizPage />} />
            <Route path="/quiz/attempts/:attemptId/result" element={<QuizResultPage />} />
            <Route path="/ai-tutor" element={<AITutorPage />} />
            <Route path="/study-resources" element={<StudyResourcesPage />} />
          </Route>

          <Route element={<ProtectedRoute allow={["INSTRUCTOR"]} />}>
            <Route path="/instructor" element={<InstructorDashboardPage />} />
            <Route path="/instructor/courses" element={<InstructorCoursesPage />} />
            <Route path="/instructor/courses/:id/edit" element={<CourseEditorPage />} />
            <Route path="/instructor/courses/:id/analytics" element={<CourseAnalyticsPage />} />
            <Route path="/instructor/quizzes/:quizId/edit" element={<QuizEditorPage />} />
          </Route>

          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </PageErrorBoundary>
  );
}
