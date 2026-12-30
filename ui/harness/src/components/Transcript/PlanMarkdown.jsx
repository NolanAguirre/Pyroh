import { useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Button, speechSourcePositions, writeClipboardText } from 'component-library'
import { MarkdownLink } from '../../common/TextWithLinks'
import { displayFileLinks } from './fileLinks'

const PlanMarkdown = ({ plan, sourceId }) => {
  const [raw, setRaw] = useState(false)
  const [copyResult, setCopyResult] = useState(null)

  useEffect(() => {
    if (!copyResult) return
    const timer = setTimeout(() => setCopyResult(null), 2000)
    return () => clearTimeout(timer)
  }, [copyResult])

  const copy = async () => {
    setCopyResult(null)
    const copied = await writeClipboardText(plan)
    setCopyResult(copied ? 'Copied' : 'Copy failed')
  }

  if (!plan) return <p className="hint">Writing plan…</p>

  return (
    <div className="tx__markdown-wrap">
      <div className="tx__markdown-actions">
        <Button
          variant={raw ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={raw}
          onClick={() => setRaw((on) => !on)}
          devId="hr3k8m2"
        >
          Raw
        </Button>
        <Button variant="ghost" size="sm" onClick={copy} devId="hr6p1w4">
          {copyResult ?? 'Copy'}
        </Button>
      </div>
      {raw
        ? <pre className="tx__pre tx__markdown-raw" data-speech-source-id={sourceId}>{plan}</pre>
        : (
          <div className="tx__markdown" data-speech-source-id={sourceId}>
            <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[speechSourcePositions]} components={{ a: MarkdownLink }}>{displayFileLinks(plan)}</ReactMarkdown>
          </div>
        )}
    </div>
  )
}

export default PlanMarkdown
