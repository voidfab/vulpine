// The welcome window's Connections page, after the permissions. One row per connector the gateway
// registers (connections.ts): what connecting it unlocks, its live state and next step, and its one action, which
// opens the steps read from the README that walks it ("Show me how"). Read-only: linking happens where the steps say
// (a terminal, a phone, ChatGPT), and the row turns Connected by itself on the next read. Styles: welcome.css (the
// shared window) and connections.css (this page's additions), both under .welcome.
import { useState } from 'react'

import {
  connectionStatus,
  connectionTone,
  stepParts,
  type ConnectionFact,
  type ConnectionRow,
  type ConnectionsView,
} from './connections'
import { denseOwn, ownProp, sanitizeUiText } from './textSanitize'

export type ConnectionsPageProps = {
  view: ConnectionsView
  /** Back to the permissions (absent: not drawn). */
  onBack?: () => void
  /** Done / Later (absent: not drawn). */
  onClose?: () => void
  /** Rows whose steps start open (the showcase's states). */
  initialOpen?: readonly string[]
  error?: string | null
}

function Step({ text }: { text: string }) {
  return (
    <li className="connectionStep">
      {stepParts(sanitizeUiText(text)).map((part, index) => (part.code ? <code key={index}>{part.text}</code> : <span key={index}>{part.text}</span>))}
    </li>
  )
}

/** What it does once connected (`Reads aloud`, `Cadence`) and what its adapter last said
 * (`Sources`, `Last fetched`), as label and words. */
function Facts({ id, facts }: { id: string; facts: readonly ConnectionFact[] }) {
  const safeId = sanitizeUiText(id)
  const items = denseOwn(facts).filter((fact) => fact !== null && typeof fact === 'object')
  return (
    <dl className="connectionFacts" data-connection-facts={safeId}>
      {items.map((fact, index) => {
        const label = sanitizeUiText(ownProp(fact, 'label'))
        return (
          <div key={`${label}-${index}`} className="connectionFact" data-connection-fact={label}>
            <dt>{label}</dt>
            <dd>{sanitizeUiText(ownProp(fact, 'says'))}</dd>
          </div>
        )
      })}
    </dl>
  )
}

function Row({ row, open, onToggle }: { row: ConnectionRow; open: boolean; onToggle: () => void }) {
  const safeId = sanitizeUiText(ownProp(row, 'id'))
  const safeState = sanitizeUiText(ownProp(row, 'state'))
  const tone = connectionTone(safeState)
  const howId = `connection-how-${safeId}`
  const safeWhy = sanitizeUiText(ownProp(row, 'why'))
  const safeNext = sanitizeUiText(ownProp(row, 'next_step'))
  const note = safeState === 'ok' ? 'Nothing left to do here.' : (safeNext || safeWhy || ' ')
  const rawTools = ownProp(row, 'tools')
  const tools = Array.isArray(rawTools) ? denseOwn(rawTools) : []
  const rawSteps = ownProp(row, 'steps')
  const steps = Array.isArray(rawSteps) ? denseOwn(rawSteps) : []
  const rawFacts = ownProp(row, 'facts')
  const facts = Array.isArray(rawFacts) ? denseOwn(rawFacts).filter((fact) => fact !== null && typeof fact === 'object') : []
  return (
    <li className="welcomeRow connectionRow" data-connection={safeId} data-tone={tone} data-state={safeState} data-open={open ? 'true' : 'false'}>
      <span className="welcomeMark" aria-hidden="true" />
      <div className="welcomeText">
        <div className="welcomeHead">
          <span className="welcomeLabel">{sanitizeUiText(ownProp(row, 'label'))}</span>
          <span className="welcomeStatus" data-connection-status={safeId} role="status">{connectionStatus(safeState)}</span>
        </div>
        <p className="welcomePurpose">{sanitizeUiText(ownProp(row, 'unlocks'))}</p>
        {safeWhy && safeState !== 'ok' && <p className="connectionWhy">{safeWhy}</p>}
        <p className="welcomeNote" data-connection-next={safeId}>{note}</p>
        {facts.length > 0 && <Facts id={safeId} facts={facts} />}
        {tools.length > 0 && (
          <p className="connectionTools" aria-label="Tools it unlocks">
            {tools.map((tool, index) => {
              const safeTool = sanitizeUiText(tool)
              return <code key={`${safeTool}-${index}`}>{safeTool}</code>
            })}
          </p>
        )}
      </div>
      <div className="welcomeActions">
        <button
          type="button"
          className="welcomeButton"
          data-action={safeState === 'ok' || steps.length === 0 ? undefined : 'steps'}
          data-connection-action={safeId}
          aria-expanded={open}
          aria-controls={howId}
          disabled={steps.length === 0}
          onClick={onToggle}
        >
          {open ? 'Hide steps' : safeState === 'ok' ? 'Show steps' : sanitizeUiText(ownProp(row, 'action'))}
        </button>
      </div>
      {open && (
        <div className="connectionHow" id={howId} data-connection-how={safeId}>
          <ol className="connectionSteps">
            {steps.map((step, index) => <Step key={index} text={typeof step === 'string' ? step : ''} />)}
          </ol>
          <p className="connectionSource">From <code>{sanitizeUiText(ownProp(row, 'guide'))}</code>, on the Mac the gateway runs on.</p>
        </div>
      )}
    </li>
  )
}

const SOURCE_NOTE: Readonly<Record<ConnectionsView['source'], string | null>> = {
  this_mac: null,
  stale: 'The gateway on this Mac has not updated these in a while: it may be stopped. They are its last word.',
  elsewhere: null,
}

function isConnectionsSource(value: unknown): value is ConnectionsView['source'] {
  return typeof value === 'string' && Object.hasOwn(SOURCE_NOTE, value)
}

function ownRows(view: unknown): ConnectionRow[] {
  const raw = ownProp(view, 'rows')
  if (!Array.isArray(raw)) return []
  return denseOwn(raw).filter((row): row is ConnectionRow => row !== null && typeof row === 'object')
}

function initOpenSet(initialOpen: readonly string[]): ReadonlySet<string> {
  const out = new Set<string>()
  const entries = Array.isArray(initialOpen) ? denseOwn(initialOpen) : []
  for (const id of entries) {
    if (typeof id === 'string') out.add(sanitizeUiText(id))
  }
  return out
}

export function ConnectionsPage({ view, onBack, onClose, initialOpen = [], error }: ConnectionsPageProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => initOpenSet(initialOpen))
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const rawSource = ownProp(view, 'source')
  const allSet = ownProp(view, 'all_set') === true
  const rows = ownRows(view)
  const state = rawSource === 'elsewhere' ? 'elsewhere' : allSet ? 'all-set' : 'pending'
  const sourceNote = isConnectionsSource(rawSource) ? SOURCE_NOTE[rawSource] : null
  const safeSummary = sanitizeUiText(ownProp(view, 'summary'))
  const safeError = error ? sanitizeUiText(error) : ''
  return (
    <main className="welcome connections" data-welcome={allSet ? 'all-set' : 'pending'} data-connections={state} aria-labelledby="connections-title">
      <header className="welcomeTop">
        <p className="welcomeEyebrow">Connections</p>
        <h1 id="connections-title">Connect your accounts</h1>
        <p className="welcomeLead">
          Some tools need an account linked on the Mac the gateway runs on. Connect the ones you want; each row turns
          Connected by itself once its steps are done.
        </p>
        {sourceNote && <p className="connectionStale" role="note">{sourceNote}</p>}
      </header>
      {rows.length > 0 ? (
        <ul className="welcomeRows connectionRows" aria-label="Connections">
          {rows.map((row, index) => {
            const safeId = sanitizeUiText(ownProp(row, 'id'))
            return (
              <Row
                key={`${safeId}-${index}`}
                row={row}
                open={open.has(safeId)}
                onToggle={() => toggle(safeId)}
              />
            )
          })}
        </ul>
      ) : (
        <p className="welcomeEmpty" data-connections-empty>{safeSummary}</p>
      )}
      {safeError && <p className="welcomeError" role="alert">{safeError}</p>}
      <footer className="welcomeFoot">
        <p className="welcomeSummary" data-connections-summary={state} aria-live="polite">
          {rawSource === 'elsewhere' ? 'Nothing to connect from this Mac.' : safeSummary}
        </p>
        <div className="welcomeFootRow connectionFootRow">
          {typeof onBack === 'function' && (
            <button type="button" className="welcomeButton" data-connections-back onClick={onBack}>
              Back to permissions
            </button>
          )}
          {typeof onClose === 'function' && (
            <button type="button" className="welcomeButton welcomeDone" data-connections-close onClick={onClose}>
              {allSet || rawSource === 'elsewhere' ? 'Done' : 'Later'}
            </button>
          )}
        </div>
      </footer>
    </main>
  )
}

/** The permissions page's way to the Connections page: drawn under the grants while the gateway has connectors here. */
export function ConnectionsNext({ view, onOpen }: { view: ConnectionsView; onOpen: () => void }) {
  const rawSource = ownProp(view, 'source')
  const rows = ownRows(view)
  if (rawSource === 'elsewhere' || rows.length === 0) return null
  const rawLeft = ownProp(view, 'left')
  const left =
    typeof rawLeft === 'number' && Number.isFinite(rawLeft) && rawLeft > 0
      ? Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(rawLeft))
      : 0
  const allSet = ownProp(view, 'all_set') === true
  return (
    <section className="welcomeSection connectionsNext" data-connections-next={allSet ? 'all-set' : 'pending'}>
      <h2>Connections</h2>
      <div className="connectionsNextRow">
        <p className="welcomeLead">{sanitizeUiText(ownProp(view, 'summary'))}</p>
        <button type="button" className="welcomeButton" data-connections-open onClick={typeof onOpen === 'function' ? onOpen : undefined}>
          {left > 0 ? `Connect accounts (${left})` : 'Review connections'}
        </button>
      </div>
    </section>
  )
}
