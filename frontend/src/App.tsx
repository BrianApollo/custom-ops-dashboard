import { Tooltip } from "radix-ui";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { AuthProvider } from "./auth";
import { Shell } from "./components/Shell";
import { CampaignView } from "./pages/CampaignView";
import { EditorPortal } from "./pages/EditorPortal";
import { Emails } from "./pages/Emails";
import { Infrastructure } from "./pages/Infrastructure";
import { Login } from "./pages/Login";
import { Manage } from "./pages/Manage";
import { Overview } from "./pages/Overview";
import { CampaignLauncher } from "./pages/launcher/CampaignLauncher";
import { AdAccounts } from "./pages/AdAccounts";
import { FbPages } from "./pages/FbPages";
import { Cards } from "./pages/Cards";
import { PrimarySetup } from "./pages/PrimarySetup";
import { Products } from "./pages/Products";
import { ProfileHub } from "./pages/ProfileHub";
import { Rules } from "./pages/Rules";
import { Schedules } from "./pages/Schedules";
import { SupplierConnect } from "./pages/SupplierConnect";
import { Users } from "./pages/Users";

export function App() {
  return (
    <BrowserRouter>
      <Tooltip.Provider delayDuration={300}>
        <Routes>
          {/* a supplier's private link: no login, and outside everything else */}
          <Route path="/connect/:key" element={<SupplierConnect />} />
          <Route path="*" element={<Dashboard />} />
        </Routes>
      </Tooltip.Provider>
    </BrowserRouter>
  );
}

function Dashboard() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<Shell />}>
          <Route index element={<Overview />} />
          <Route path="products" element={<Products />} />
          <Route path="campaigns/:id/launch" element={<CampaignLauncher />} />
          <Route path="manage" element={<Manage />} />
          <Route path="schedules" element={<Schedules />} />
          <Route path="campaigns/:id" element={<CampaignView />} />
          <Route path="rules" element={<Rules />} />
          <Route path="setups" element={<PrimarySetup />} />
          <Route path="ad-accounts" element={<AdAccounts />} />
          <Route path="fb-pages" element={<FbPages />} />
          <Route path="cards" element={<Cards />} />
          {/* the page was called Primary Setup until 2026-12-24; old links still land on it */}
          <Route path="primary-setup" element={<Navigate to="/setups" replace />} />
          <Route path="infrastructure" element={<Infrastructure />} />
          <Route path="profile-hub" element={<ProfileHub />} />
          <Route path="emails" element={<Emails />} />
          <Route path="users" element={<Users />} />
          <Route path="videos" element={<EditorPortal />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  );
}
