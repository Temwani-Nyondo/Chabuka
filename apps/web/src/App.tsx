import { PageSkeleton } from './components/ui';
import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import ProtectedRoute from './auth/ProtectedRoute';
import { useAuth } from './auth/AuthContext';
import AppShell from './components/AppShell';
import { lastWorkspace } from './lib/workspace';
import LandingPage from './pages/LandingPage';
import InvitePage from './pages/InvitePage';
import LoginPage from './pages/LoginPage';
import NotificationsPage from './pages/NotificationsPage';
import CirclesPage from './pages/CirclesPage';
import HomePage from './pages/HomePage';
import ExplorePage from './pages/ExplorePage';
import TeamDetailPage from './pages/TeamDetailPage';
import TeamsPage from './pages/TeamsPage';
import ProfilePage from './pages/ProfilePage';
import GamePage from './pages/GamePage';
import CircleChannelPage from './pages/CircleChannelPage';

// Screens most people open rarely (venue tools, races, golf, scoreboard, studio, admin...) load when first opened,
// so the first visit downloads only the everyday app. They used to be one 1.4 MB file loaded before anything showed.
const WaitAppConnectPage = lazy(() => import('./pages/WaitAppConnectPage'));
const WaitAppPersonPage = lazy(() => import('./pages/WaitAppPersonPage'));
const MoneyPage = lazy(() => import('./pages/MoneyPage'));
const VenueWaitAppReturnPage = lazy(() => import('./pages/VenueWaitAppReturnPage'));
const GolfDayCreatePage = lazy(() => import('./pages/GolfDayCreatePage'));
const GolfDayPage = lazy(() => import('./pages/GolfDayPage'));
const FamilyPage = lazy(() => import('./pages/FamilyPage'));
const FamilyJoinPage = lazy(() => import('./pages/FamilyJoinPage'));
const ChildPassPage = lazy(() => import('./pages/ChildPassPage'));
const OrgsPage = lazy(() => import('./pages/OrgsPage'));
const PlansPage = lazy(() => import('./pages/PlansPage'));
const SafeguardingReportPage = lazy(() => import('./pages/SafeguardingReportPage'));
const AdminSafeguardingPage = lazy(() => import('./pages/AdminSafeguardingPage'));
const MyPlacesPage = lazy(() => import('./pages/MyPlacesPage'));
const SeasonsPage = lazy(() => import('./pages/SeasonPages').then((m) => ({ default: m.SeasonsPage })));
const SeasonPage = lazy(() => import('./pages/SeasonPages').then((m) => ({ default: m.SeasonPage })));
const PoolHomePage = lazy(() => import('./pages/PoolPages').then((m) => ({ default: m.PoolHomePage })));
const PoolCreatePage = lazy(() => import('./pages/PoolPages').then((m) => ({ default: m.PoolCreatePage })));
const PoolEventPage = lazy(() => import('./pages/PoolEventPage').then((m) => ({ default: m.PoolEventPage })));
const ScoreStripPage = lazy(() => import('./pages/ScoreStripPage'));
const PoolRankingPage = lazy(() => import('./pages/PoolRankingPage'));
const PoolSharedPage = lazy(() => import('./pages/PoolEventPage').then((m) => ({ default: m.PoolSharedPage })));
const OrgPage = lazy(() => import('./pages/OrgPage'));
const StaffJoinPage = lazy(() => import('./pages/OrgLinkPages').then((m) => ({ default: m.StaffJoinPage })));
const ParentConsentPage = lazy(() => import('./pages/ParentConsentPage'));
const RosterClaimPage = lazy(() => import('./pages/OrgLinkPages').then((m) => ({ default: m.RosterClaimPage })));
const ScoreboardViewPage = lazy(() => import('./pages/ScoreboardViewPage'));
const CourtPage = lazy(() => import('./pages/CourtPage'));
const MatchCentrePage = lazy(() => import('./pages/MatchCentrePage'));
const QuickScorePage = lazy(() => import('./pages/QuickScorePage'));
const TvPage = lazy(() => import('./pages/TvPage'));
const TvGuidePage = lazy(() => import('./pages/TvGuidePage'));
const TvWallPage = lazy(() => import('./pages/TvWallPage'));
const PrintPage = lazy(() => import('./pages/PrintPage'));
const PublicEventPage = lazy(() => import('./pages/PublicEventPage'));
const ActivityPublicPage = lazy(() => import('./pages/ActivityPublicPage'));
const PublicOrgPage = lazy(() => import('./pages/PublicOrgPage'));
const ImpactReportPage = lazy(() => import('./pages/EventExtrasPages').then((m) => ({ default: m.ImpactReportPage })));
const PosterPage = lazy(() => import('./pages/EventExtrasPages').then((m) => ({ default: m.PosterPage })));
const EmbedPage = lazy(() => import('./pages/EventExtrasPages').then((m) => ({ default: m.EmbedPage })));
const ScoreboardControlPage = lazy(() => import('./pages/ScoreboardControlPage'));
const AdminVenuesPage = lazy(() => import('./pages/AdminVenuesPage'));
const CompetitionsPage = lazy(() => import('./pages/CompetitionsPage'));
const GafferPage = lazy(() => import('./pages/GafferPage'));
const GuestBookingPage = lazy(() => import('./pages/GuestBookingPage'));
const VenueProfilePage = lazy(() => import('./pages/VenueProfilePage'));
const VenueDashboardPage = lazy(() => import('./pages/VenueDashboardPage'));
const VenueManagePage = lazy(() => import('./pages/VenueManagePage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const LineupPage = lazy(() => import('./pages/LineupPage'));
const RulesPage = lazy(() => import('./pages/RulesPage'));
const CompetitionPage = lazy(() => import('./pages/CompetitionPage'));
const CompetitionCreatePage = lazy(() => import('./pages/CompetitionCreatePage'));
const RaceCreatePage = lazy(() => import('./pages/RaceCreatePage'));
const CreatorStudioPage = lazy(() => import('./pages/CreatorStudioPage'));
const PlayerPage = lazy(() => import('./pages/PlayerPage'));
const RacePage = lazy(() => import('./pages/RacePage'));
const RacePostersPage = lazy(() => import('./pages/RacePostersPage'));
const RaceEnterPage = lazy(() => import('./pages/RaceEnterPage'));
const FinishLinePage = lazy(() => import('./pages/FinishLinePage'));
const BroadcastPage = lazy(() => import('./pages/BroadcastPage'));
const ScorePage = lazy(() => import('./pages/ScorePage'));
const CompetitionRegisterPage = lazy(() => import('./pages/CompetitionRegisterPage'));
const LeaguesPage = lazy(() => import('./pages/LeaguesPage'));
const LeagueCreatePage = lazy(() => import('./pages/LeagueCreatePage'));
const LeaguePage = lazy(() => import('./pages/LeaguePage'));
const LeagueJoinPage = lazy(() => import('./pages/LeagueJoinPage'));
const AddTeamsPage = lazy(() => import('./pages/AddTeamsPage'));
const OrgSetupPage = lazy(() => import('./pages/OrgSetupPage'));
const OnboardingPage = lazy(() => import('./pages/OnboardingPage'));
const VenueJoinPage = lazy(() => import('./pages/VenueJoinPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'));
const CommunityPage = lazy(() => import('./pages/PolicyPages').then((m) => ({ default: m.CommunityPage })));
const DataDeletionPage = lazy(() => import('./pages/PolicyPages').then((m) => ({ default: m.DataDeletionPage })));
const PrivacyPage = lazy(() => import('./pages/PolicyPages').then((m) => ({ default: m.PrivacyPage })));
const SafeguardingPage = lazy(() => import('./pages/PolicyPages').then((m) => ({ default: m.SafeguardingPage })));
const ConsentNoticePage = lazy(() => import('./pages/PolicyPages').then((m) => ({ default: m.ConsentNoticePage })));
const SchoolAgreementPage = lazy(() => import('./pages/PolicyPages').then((m) => ({ default: m.SchoolAgreementPage })));
const TermsPage = lazy(() => import('./pages/PolicyPages').then((m) => ({ default: m.TermsPage })));
const CreatorPage = lazy(() => import('./pages/CreatorPage'));
const CreatorPostPage = lazy(() => import('./pages/CreatorPage').then((m) => ({ default: m.CreatorPostPage })));

function LandingGate() {
  const { loading, user } = useAuth();
  if (loading)
    return <PageSkeleton />;
  if (user) return <Navigate to={lastWorkspace()} replace />;
  return <LandingPage />;
}

export default function App() {
  const { loading, user } = useAuth();
  return (
    <Suspense fallback={<PageSkeleton />}>
    <Routes>
      <Route path="/" element={<LandingGate />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/i/:code" element={<InvitePage />} />
      <Route path="/invite/:code" element={<InvitePage />} />
      <Route path="/invite" element={<InvitePage />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/terms" element={<TermsPage />} />
      <Route path="/community" element={<CommunityPage />} />
      <Route path="/data-deletion" element={<DataDeletionPage />} />
      <Route path="/safeguarding" element={<SafeguardingPage />} />
      <Route path="/consent-notice" element={<ConsentNoticePage />} />
      <Route path="/school-agreement" element={<SchoolAgreementPage />} />
      <Route path="/s/:code" element={<ScoreboardViewPage />} />
      <Route path="/match/:kind/:id" element={<MatchCentrePage />} />
      <Route path="/score" element={<QuickScorePage />} />
      <Route path="/s/:code/strip" element={<ScoreStripPage />} />
      <Route path="/tv/:id/strip" element={<ScoreStripPage />} />
      <Route path="/tv" element={<TvGuidePage />} />
      <Route path="/tv/wall" element={<TvWallPage />} />
      <Route path="/tv/rotate" element={<TvPage />} />
      <Route path="/tv/:id" element={<TvPage />} />
      <Route path="/print/:id" element={<PrintPage />} />
      <Route path="/c" element={<CourtPage />} />
      <Route path="/c/:code" element={<CourtPage />} />
      <Route path="/e/:id" element={<PublicEventPage />} />
      <Route path="/a/:id" element={<ActivityPublicPage />} />
      <Route path="/scorekeeper" element={<ScorePage />} />
      <Route path="/e/:id/report" element={<ImpactReportPage />} />
      <Route path="/e/:id/poster" element={<PosterPage />} />
      <Route path="/e/:id/embed" element={<EmbedPage />} />
      <Route path="/o/:id" element={<PublicOrgPage />} />
      <Route path="/pass/:token" element={<ChildPassPage />} />
      {/* Links organisations and families send: they open signed out too (sign-up right on the page). */}
      <Route path="/family/join/:code" element={<FamilyJoinPage />} />
      <Route path="/org/join/:code" element={<StaffJoinPage />} />
      <Route path="/venue/join/:code" element={<VenueJoinPage />} />
      <Route path="/r/:code" element={<RosterClaimPage />} />
      <Route path="/consent/:code" element={<ParentConsentPage />} />
      {/* A booking made without an account, opened from its email. */}
      <Route path="/booking/:token" element={<GuestBookingPage />} />
      {/* A venue's page is for anyone it is shared with; signed in, it sits inside the app below. */}
      {!loading && !user ? <Route path="/venues/:venueId" element={<VenueProfilePage />} /> : null}
      {/* The invite opens signed out too, with sign-up on the page. A league's page is public the same way. */}
      {/* A shared pool tournament: open to anyone. */}
      <Route path="/p/:id" element={<PoolSharedPage />} />
      {!loading && !user ? <Route path="/pool/ranking/:id" element={<PoolRankingPage />} /> : null}
      {!loading && !user ? <Route path="/pool/:id" element={<PoolEventPage />} /> : null}
      <Route path="/leagues/join/:code" element={<LeagueJoinPage />} />
      {!loading && !user ? <Route path="/leagues/:id" element={<LeaguePage />} /> : null}
      <Route element={<ProtectedRoute />}>
        <Route path="/onboarding" element={<OnboardingPage />} />
        <Route path="/connect/waitapp" element={<WaitAppConnectPage />} />
        <Route path="/connect/waitapp-person" element={<WaitAppPersonPage />} />
        <Route path="/venues/waitapp/return" element={<VenueWaitAppReturnPage />} />
        <Route path="/scoreboard/:id/control" element={<ScoreboardControlPage />} />
        <Route element={<AppShell />}>
          <Route path="today" element={<HomePage />} />
          <Route path="places" element={<MyPlacesPage />} />
          <Route path="home" element={<Navigate to="/today" replace />} />
          <Route path="explore" element={<ExplorePage />} />
          <Route path="games/:id" element={<GamePage />} />
          <Route path="lineup/:type/:id" element={<LineupPage />} />
          <Route path="rules/:type/:id" element={<RulesPage />} />
          <Route path="teams" element={<TeamsPage />} />
          <Route path="teams/:id" element={<TeamDetailPage />} />
          <Route path="gaffer" element={<GafferPage />} />
          <Route path="add-teams" element={<AddTeamsPage />} />
          <Route path="leagues" element={<LeaguesPage />} />
          <Route path="leagues/new" element={<LeagueCreatePage />} />
          <Route path="leagues/:id" element={<LeaguePage />} />
          <Route path="board" element={<CompetitionsPage />} />
          <Route path="competitions" element={<CompetitionsPage />} />
          <Route path="competitions/new" element={<CompetitionCreatePage />} />
          <Route path="races/new" element={<RaceCreatePage />} />
          <Route path="circles/:id" element={<CircleChannelPage />} />
          <Route path="money/:kind/:id" element={<MoneyPage />} />
          <Route path="creator/:handle" element={<CreatorPage />} />
          <Route path="creator/:handle/:postId" element={<CreatorPostPage />} />
          <Route path="c/:handle/:postId" element={<CreatorPostPage />} />
          <Route path="studio" element={<CreatorStudioPage />} />
          <Route path="players/:id" element={<PlayerPage />} />
          <Route path="races/:id" element={<RacePage />} />
          <Route path="races/:id/posters" element={<RacePostersPage />} />
          <Route path="golf/new" element={<GolfDayCreatePage />} />
          <Route path="golf/:id" element={<GolfDayPage />} />
          <Route path="races/:id/enter" element={<RaceEnterPage />} />
          <Route path="races/:id/line" element={<FinishLinePage />} />
          <Route path="broadcast/:id" element={<BroadcastPage />} />
          <Route path="competitions/:id" element={<CompetitionPage />} />
          <Route path="competitions/:id/register" element={<CompetitionRegisterPage />} />
          <Route path="circles" element={<CirclesPage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="you" element={<ProfilePage />} />
          <Route path="you/settings" element={<SettingsPage />} />
            <Route path="family" element={<FamilyPage />} />
            <Route path="orgs" element={<OrgsPage />} />
            <Route path="plans" element={<PlansPage />} />
            <Route path="safeguarding/report" element={<SafeguardingReportPage />} />
            <Route path="seasons" element={<SeasonsPage />} />
            <Route path="seasons/:id" element={<SeasonPage />} />
            <Route path="pool" element={<PoolHomePage />} />
            <Route path="pool/new" element={<PoolCreatePage />} />
            <Route path="pool/ranking/:id" element={<PoolRankingPage />} />
            <Route path="pool/:id" element={<PoolEventPage />} />
            <Route path="orgs/:id" element={<OrgPage />} />
            <Route path="orgs/:id/setup" element={<OrgSetupPage />} />
          <Route path="profile" element={<Navigate to="/you" replace />} />
          <Route path="venues/dashboard" element={<VenueDashboardPage />} />
          <Route path="admin/venues" element={<AdminVenuesPage />} />
          <Route path="admin/safeguarding" element={<AdminSafeguardingPage />} />
          <Route path="venues/:venueId" element={<VenueProfilePage />} />
          <Route path="venues/:venueId/manage" element={<VenueManagePage />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
  );
}
