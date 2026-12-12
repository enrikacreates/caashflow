import { getSettings, getAccounts, getPriorityCategories } from '@/app/actions/settings'
import { getTeamMembers, getUserTeamsWithNames } from '@/app/actions/team'
import { getProfile } from '@/app/actions/profile'
import { getFamilyShareInfo } from '@/app/actions/requests'
import { getConnectedApps } from '@/app/actions/connected-apps'
import { getAuthUser } from '@/lib/session'
import SettingsForm from '@/components/settings/SettingsForm'
import DataManagement from '@/components/settings/DataManagement'
import MembersPanel from '@/components/settings/MembersPanel'
import AccountsPanel from '@/components/settings/AccountsPanel'
import CategoriesPanel from '@/components/settings/CategoriesPanel'
import ProfilePanel from '@/components/settings/ProfilePanel'
import FamilyShareCard from '@/components/settings/FamilyShareCard'
import ConnectedAppsCard from '@/components/settings/ConnectedAppsCard'
import type { Settings } from '@/lib/types'

export default async function SettingsPage() {
  const [settings, members, user, accounts, categories, profile, teams, family, connectedApps] = await Promise.all([
    getSettings() as Promise<Settings>,
    getTeamMembers(),
    getAuthUser(),
    getAccounts(),
    getPriorityCategories(),
    getProfile(),
    getUserTeamsWithNames(),
    getFamilyShareInfo(),
    getConnectedApps(),
  ])

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-h1 font-bold text-text-heading">Settings</h1>
        <p className="text-body text-text-muted mt-1">Manage your profile, deductions, and data</p>
      </div>

      <ProfilePanel
        profile={profile}
        email={user?.email ?? ''}
        teams={teams ?? []}
      />
      <FamilyShareCard name={family?.name ?? ''} slug={family?.slug ?? null} />
      <ConnectedAppsCard apps={connectedApps} />
      <SettingsForm settings={settings} accounts={accounts ?? []} />
      <AccountsPanel accounts={accounts ?? []} />
      <CategoriesPanel categories={categories ?? []} />
      <MembersPanel members={members ?? []} currentUserId={user?.id ?? ''} />
      <DataManagement />
    </div>
  )
}
