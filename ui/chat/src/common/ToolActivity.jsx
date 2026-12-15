import { Badge, DevScope } from 'component-library'

const labels = { list_files: 'List files', search_files: 'Search files', read_file: 'Read file', write_file: 'Write file', delete_file: 'Delete file', fetch: 'Fetch URL', read_chat: 'Read chat', spawn_subagent: 'Spawn subagent' }
const statuses = { running: 'Working', completed: 'Done', failed: 'Failed', interrupted: 'Interrupted' }
const tones = { running: 'info', completed: 'success', failed: 'danger', interrupted: 'warning' }

const ToolActivity = ({ devId, activity = [] }) => {
  if (!activity.length) return null

  const entries = activity.flatMap(item => {
    if (!item.items?.length) return [item]
    return item.items.map((request, index) => {
      const result = item.result?.results?.[index]
      return {
        ...item,
        ...request,
        call_id: `${item.call_id}:${index}`,
        status: result ? result.interrupted ? 'interrupted' : result.ok ? 'completed' : 'failed' : item.status,
        result: result ?? item.result
      }
    })
  })

  return (
    <DevScope id={devId}>
      <ul className="tool-activity column" aria-label="Tool activity">
        {entries.map(item => (
          <DevScope id="mun17jn" key={item.call_id} state={{ callId: item.call_id, status: item.status, name: item.name }}>
            <li className={`tool-activity__item tool-activity__item--${item.status} column card-section`}>
              <div className="row tool-activity__header">
                <div className="row tool-activity__title">
                  <strong>{labels[item.name] || 'Tool'}{item.mode ? ` · ${item.mode}` : ''}</strong>
                  {item.path !== null && item.path !== undefined && <code className="tool-activity__path">{item.path || '/'}</code>}
                </div>
                <Badge variant={tones[item.status] || 'neutral'} size="small">{statuses[item.status] || item.status}</Badge>
              </div>
              {item.url && <p className="tool-activity__url">{item.url}</p>}
              {item.result?.final_url && item.result.final_url !== item.url && <p className="tool-activity__url">Final URL: {item.result.final_url}</p>}
              {item.result?.error && <p className="tool-activity__error">{item.result.error}</p>}
              {item.name === 'spawn_subagent' && item.result?.id && <p className="tool-activity__meta">Subagent <code>{item.result.id}</code></p>}
              {item.name === 'spawn_subagent' && item.result?.writes?.length > 0 && (
                <details className="tool-activity__listing">
                  <summary>{item.result.writes.length} {item.result.writes.length === 1 ? 'write' : 'writes'}</summary>
                  <ul className="tool-activity__entries column">
                    {item.result.writes.map((write, index) => <li key={index}><code>{write.path}</code> · {write.mode}</li>)}
                  </ul>
                </details>
              )}
              {item.name === 'fetch' && item.result?.content_type && <p className="tool-activity__meta">{item.result.content_type}{item.result.status ? ` · HTTP ${item.result.status}` : ''}</p>}
              {item.name === 'fetch' && item.result?.truncated && <p className="tool-activity__meta">More content available from character {item.result.next_start_index.toLocaleString()}</p>}
              {item.result?.notice && <p className="tool-activity__meta">{item.result.notice}</p>}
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
