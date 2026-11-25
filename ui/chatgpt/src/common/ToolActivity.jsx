import { Badge, DevScope } from 'component-library'

const labels = { list_files: 'List files', search_files: 'Search files', read_file: 'Read file', write_file: 'Write file' }
const statuses = { running: 'Working', completed: 'Done', failed: 'Failed', interrupted: 'Interrupted' }
const tones = { running: 'info', completed: 'success', failed: 'danger', interrupted: 'warning' }

const ToolActivity = ({ devId, activity = [] }) => {
  if (!activity.length) return null

  return (
    <DevScope id={devId}>
      <ul className="tool-activity column" aria-label="File activity">
        {activity.map(item => (
          <DevScope id="mun17jn" key={item.call_id} state={{ callId: item.call_id, status: item.status, name: item.name }}>
            <li className={`tool-activity__item tool-activity__item--${item.status} column card-section`}>
              <div className="row tool-activity__header">
                <div className="row tool-activity__title">
                  <strong>{labels[item.name] || 'File tool'}{item.mode ? ` · ${item.mode}` : ''}</strong>
                  {item.path !== null && item.path !== undefined && <code className="tool-activity__path">{item.path || '/'}</code>}
                </div>
                <Badge variant={tones[item.status] || 'neutral'} size="small">{statuses[item.status] || item.status}</Badge>
              </div>
              {item.result?.error && <p className="tool-activity__error">{item.result.error}</p>}
              {item.result?.ok && typeof item.result.bytes === 'number' && <p className="tool-activity__meta">{item.result.bytes.toLocaleString()} bytes</p>}
              {item.query && <p className="tool-activity__meta">Search: {item.query}</p>}
              {item.result?.matches && (
                <details className="tool-activity__listing">
                  <summary>{item.result.matches.length} matching lines{item.result.truncated ? ' · search limit reached' : ''}</summary>
                  <ul className="tool-activity__entries column">
                    {item.result.matches.map(match => <li key={`${match.path}:${match.line}`}><code>{match.path}:{match.line}</code> · {match.snippet}</li>)}
                  </ul>
                </details>
              )}
              {item.result?.entries && (
                <details className="tool-activity__listing">
                  <summary>{item.result.entries.length} entries{item.result.truncated ? ' · list limit reached' : ''}</summary>
                  <ul className="tool-activity__entries column">
                    {item.result.entries.map(entry => <li key={entry.path}><code>{entry.path}{entry.type === 'directory' ? '/' : ''}</code>{typeof entry.bytes === 'number' ? ` · ${entry.bytes.toLocaleString()} bytes` : ''}</li>)}
                  </ul>
                </details>
              )}
            </li>
          </DevScope>
        ))}
      </ul>
    </DevScope>
  )
}

export default ToolActivity
