import { useState } from 'react'
import { CodeDiff, DevScope, Fold, FoldContent, FoldDisplay, FoldTrigger, writeClipboardText } from 'component-library'
import CopyButton from '../../common/CopyButton'
import { providerSections } from './speechSources'
import { usePromptGrouping } from '../../common/promptGrouping'
import { RunLinks } from './RunLinks'

const kinds = {
  system: 'Harness instructions',
  user: 'User text',
  rewritten: 'Rewritten user text',
  context: 'Added context',
}

const ProviderPrompt = ({ prompt, devId, plain = false, sourceId }) => {
  const [compare, setCompare] = useState(false)
  const grouped = usePromptGrouping()
  const sections = providerSections(prompt)
  const legend = [...new Map(sections.map((section) => {
    const kind = kinds[section.kind] ? section.kind : 'unknown'
    const label = section.label || kinds[kind] || 'Source unavailable'
    return [`${kind}:${label}`, { kind, label }]
  })).values()]
  const hasOriginal = typeof prompt.originalText === 'string'
  const hasRewrite = hasOriginal && typeof prompt.rewrittenText === 'string'
    && prompt.originalText !== prompt.rewrittenText
  const hasRewrittenSection = sections.some((section) => section.kind === 'rewritten')
  const indexed = sections.map((section, index) => ({ section, index }))
  const userSections = indexed.filter(({ section }) => section.kind === 'user')
  const includedSections = indexed.filter(({ section }) => section.kind !== 'user')
  const showGroup = grouped && (includedSections.length > 0 || hasRewrite)

  const renderSection = ({ section, index }, open) => {
    const kind = kinds[section.kind] ? section.kind : 'unknown'
    return (
      <DevScope key={index} id="3utx2t3" state={{ index, kind }}>
        <div className={`tx__prompt-section tx__prompt-section--${kind}`}>
          <CopyButton
            text={section.text}
            writeText={writeClipboardText}
            label={`Copy ${section.label || kinds[section.kind] || 'section text'}`}
            className="tx__user-copy tx__prompt-copy"
          />
          <Fold defaultOpen={open}>
            <FoldTrigger>{section.label || kinds[section.kind] || 'Source unavailable'}</FoldTrigger>
            <FoldContent>
              <div className="tx__user-body tx__prompt-text" data-speech-source-id={sourceId ? `${sourceId}:section:${index}` : undefined}><RunLinks text={section.text} /></div>
            </FoldContent>
          </Fold>
        </div>
      </DevScope>
    )
  }

  const legendView = (
    <div className="tx__prompt-legend" aria-label="Prompt sources">
      {legend.map(({ kind, label }) => (
        <span key={`${kind}:${label}`} className={`tx__prompt-source tx__prompt-source--${kind}`}>
          {label}
        </span>
      ))}
    </div>
  )

  const compareView = hasRewrite && (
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
  )

  const groupedView = (
    <>
      {userSections.length > 0 && <div className="tx__prompt-sections">{userSections.map((item) => renderSection(item, true))}</div>}
      <DevScope id="z4k8q1m" state={{ included: includedSections.length, rewrite: hasRewrite }}>
        <div className="tx__prompt-group">
          <Fold defaultOpen={false}>
            <FoldTrigger>Included prompts and rewrites ({includedSections.length + (hasRewrite ? 1 : 0)})</FoldTrigger>
            <FoldContent>
              <div className="tx__prompt-group-body">
                {legendView}
                {includedSections.length > 0 && <div className="tx__prompt-sections">{includedSections.map((item) => renderSection(item, false))}</div>}
                {compareView}
              </div>
            </FoldContent>
          </Fold>
        </div>
      </DevScope>
    </>
  )

  const sourcesView = (
    <>
      {legendView}
      <div className="tx__prompt-sections">{indexed.map((item) => renderSection(item, item.section.kind === 'rewritten' || (item.section.kind === 'user' && !hasRewrittenSection)))}</div>
      {compareView}
    </>
  )

  return (
    <DevScope id={devId} state={{ provider: prompt.provider || '', sections: sections.length, rewrite: hasRewrite, compare, plain, grouped }}>
      <div className="tx__provider-prompt">
        {plain
          ? <div className="tx__user-body tx__prompt-text" data-speech-source-id={sourceId ? `${sourceId}:provider` : undefined}><RunLinks text={prompt.text} /></div>
          : showGroup ? groupedView : sourcesView}
        <p className="tx__prompt-note">
          Exact text passed to {prompt.provider || 'the agent'} by Harness. Provider-managed system instructions and project files are separate.
        </p>
      </div>
    </DevScope>
  )
}

export default ProviderPrompt
