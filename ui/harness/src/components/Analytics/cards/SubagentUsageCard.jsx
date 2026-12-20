import { Card, CardHeader, CardLabel, CardRow, CardSection, Matrix } from 'component-library'
import { formatNumber } from '../../../format'
import Stat from '../Stat'

const ratioFormat = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 })
const shareFormat = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 })

const SubagentUsageCard = ({ usage }) => {
  if (!usage) return null
  const { topLevelAgents, subagents, models } = usage

  return (
    <Card>
      <CardHeader>Subagent usage</CardHeader>
      <CardRow>
        <Stat label="Top-level agents" value={formatNumber(topLevelAgents)} />
        <Stat label="Subagents" value={formatNumber(subagents)} />
        <Stat
          label="Agent : subagent ratio"
          value={topLevelAgents ? `1 : ${ratioFormat.format(subagents / topLevelAgents)}` : '—'}
          sub={topLevelAgents ? 'Average subagents per top-level agent' : 'No top-level agents in this selection'}
        />
      </CardRow>
      <CardSection>
        <CardLabel>Subagents by model</CardLabel>
        {models.length > 0 ? (
          <Matrix
            className="analytics__table"
            label="Subagents by model"
            rowLabel="Model"
            rows={models.map((entry) => ({ id: entry.model, ...entry }))}
            columns={[{ id: 'count', title: 'Subagents' }, { id: 'share', title: 'Share of subagents' }]}
            renderRowHeader={(row) => modelLabel(row.model)}
            renderCell={(row, column) => column.id === 'count' ? formatNumber(row.count) : shareFormat.format(row.count / subagents)}
          />
        ) : <p className="hint">No subagents in this selection.</p>}
        <p className="hint">Counts top-level agents and Harness-spawned subagents with a matching run. Each session counts once.</p>
      </CardSection>
    </Card>
  )
}

export default SubagentUsageCard
import { modelLabel } from '../../../common/modelLabel'
