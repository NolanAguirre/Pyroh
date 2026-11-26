import { useState } from 'react'
import { CodeDiff, DevScope, Fold, FoldContent, FoldDisplay, FoldTrigger } from 'component-library'
import CopyButton from '../../common/CopyButton'

const kinds = {
  system: 'Harness instructions',
  user: 'User text',
  rewritten: 'Rewritten user text',
  context: 'Added context',
}

const ProviderPrompt = ({ prompt, devId, plain = false }) => {
  const [compare, setCompare] = useState(false)
  const sections = Array.isArray(prompt.sections)
    && prompt.sections.every((section) => typeof section?.text === 'string')
    && prompt.sections.map((section) => section.text).join('') === prompt.text
    ? prompt.sections
    : [{ kind: 'unknown', label: 'Captured prompt · sources unavailable', text: prompt.text }]
  const legend = [...new Map(sections.map((section) => {
    const kind = kinds[section.kind] ? section.kind : 'unknown'
    const label = section.label || kinds[kind] || 'Source unavailable'
    return [`${kind}:${label}`, { kind, label }]
  })).values()]
  const hasOriginal = typeof prompt.originalText === 'string'
  const hasRewrite = hasOriginal && typeof prompt.rewrittenText === 'string'
    && prompt.originalText !== prompt.rewrittenText
  const hasRewrittenSection = sections.some((section) => section.kind === 'rewritten')

  return (
    <DevScope id={devId} state={{ provider: prompt.provider || '', sections: sections.length, rewrite: hasRewrite, compare, plain }}>
      <div className="tx__provider-prompt">
        {plain ? <div className="tx__user-body tx__prompt-text">{prompt.text}</div> : (
          <>
            <div className="tx__prompt-legend" aria-label="Prompt sources">
              {legend.map(({ kind, label }) => (
                <span key={`${kind}:${label}`} className={`tx__prompt-source tx__prompt-source--${kind}`}>
                  {label}
                </span>
              ))}
            </div>
            <div className="tx__prompt-sections">{sections.map((section, index) => {
              const kind = kinds[section.kind] ? section.kind : 'unknown'
              return (
                <DevScope key={index} id="3utx2t3" state={{ index, kind }}>
                  <div className={`tx__prompt-section tx__prompt-section--${kind}`}>
                    <CopyButton
                      text={section.text}
                      label={`Copy ${section.label || kinds[section.kind] || 'section text'}`}
                      className="tx__user-copy tx__prompt-copy"
                    />
                    <Fold defaultOpen={kind === 'rewritten' || (kind === 'user' && !hasRewrittenSection)}>
                      <FoldTrigger>{section.label || kinds[section.kind] || 'Source unavailable'}</FoldTrigger>
                      <FoldContent>
                        <div className="tx__user-body tx__prompt-text">{section.text}</div>
                      </FoldContent>
                    </Fold>
                  </div>
                </DevScope>
              )
            })}</div>
          </>
        )}
        {!plain && hasRewrite && (
          <DevScope id="vt8m541" state={{ compare }}>
            <FoldDisplay isOpen={compare} toggle={() => setCompare((value) => !value)}>
              <FoldTrigger>Compare original and rewritten user text</FoldTrigger>
              <FoldContent>
                {compare && (
                  <>
                    <div className="tx__prompt-compare-labels"><span>Original</span><span>Rewritten</span></div>
                    <CodeDiff original={prompt.originalText} modified={prompt.rewrittenText} filename="prompt.txt" devId="hpr7c2d" />
                  </>
                )}
              </FoldContent>
            </FoldDisplay>
          </DevScope>
        )}
        <p className="tx__prompt-note">
          Exact text passed to {prompt.provider || 'the agent'} by Harness. Provider-managed system instructions and project files are separate.
        </p>
      </div>
    </DevScope>
  )
}

export default ProviderPrompt
