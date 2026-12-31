import { lazy, Suspense } from "react";
import { Routes, Route } from "react-router-dom";
import { ProtectedRoute } from "./components/layout/ProtectedRoute";
import { PageSpinner } from "./components/ui";

// The landing page ships in the main bundle so a first visit paints without
// waiting on another request. Every other page is its own chunk, fetched when
// it is first visited: before this, every visitor downloaded all ~800 KB of
// JavaScript, the 370 KB chart library included, to see the landing page.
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

const LoginPage = lazy(pages.login);
const SignupPage = lazy(pages.signup);
const CourseDiscoveryPage = lazy(pages.discovery);
const CourseDetailPage = lazy(pages.courseDetail);
const NotFoundPage = lazy(pages.notFound);
const ProfileSettingsPage = lazy(pages.profile);

const StudentDashboardPage = lazy(pages.studentDashboard);
const CoursePlayerPage = lazy(pages.coursePlayer);
const QuizPage = lazy(pages.quiz);
const QuizResultPage = lazy(pages.quizResult);
const ProgressDashboardPage = lazy(pages.progress);
const AITutorPage = lazy(pages.aiTutor);
const StudyResourcesPage = lazy(pages.studyResources);

const InstructorDashboardPage = lazy(pages.instructorDashboard);
const InstructorCoursesPage = lazy(pages.instructorCourses);
const CourseEditorPage = lazy(pages.courseEditor);
const QuizEditorPage = lazy(pages.quizEditor);
const CourseAnalyticsPage = lazy(pages.courseAnalytics);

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
initialPage.find(([pattern]) => pattern.test(window.location.pathname))?.[1]();

export default function App() {
  // Navigations are transitions in react-router 7, so moving between pages keeps
  // the current page on screen while the next chunk loads; this fallback only
  // shows on the very first load of a lazily loaded page.
  return (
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
  );
}
