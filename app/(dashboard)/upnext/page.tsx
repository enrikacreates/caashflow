import { getBudgetRequests, getActivePeriodForRequests, getFamilyShareInfo } from '@/app/actions/requests'
import { getPriorityCategories } from '@/app/actions/settings'
import RequestsClient from '@/components/requests/RequestsClient'

export default async function UpNextPage() {
  const [requests, categories, activePeriod, familyShare] = await Promise.all([
    getBudgetRequests(),
    getPriorityCategories(),
    getActivePeriodForRequests(),
    getFamilyShareInfo(),
  ])

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-h1 font-bold text-text-heading">UpNext</h1>
        <p className="text-body text-text-muted mt-1">Spending we're planning for</p>
      </div>
      <RequestsClient
        requests={requests}
        categories={categories ?? []}
        activePeriod={activePeriod}
        familyShare={familyShare}
      />
    </div>
  )
}
