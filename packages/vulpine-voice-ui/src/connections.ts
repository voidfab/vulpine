// The Connections page's model, connector.v1. One row per connector the gateway registers:
// the census row's state, why and next step, joined with what connecting it unlocks, its one action and the steps
// read from the README that walks it. Nothing here names a connector; a new one in the gateway's registry is one
// more row on both pages. The Glyph's welcome window gets the rows from the gateway's record on its Mac; the Admin joins them from the setup census
// ([`connectionsFromCensus`]).

import { denseOwn, ownProp, sanitizeUiText } from './textSanitize'

/** One connector (the record's `ConnectionRow`, snake_case as it is sent). */
export type ConnectionRow = {
  id: string
  label: string
  /** The census's closed words: `ok`, `not_set_up`, `degraded` or `off`. */
  state: string
  why?: string
  next_step?: string
  unlocks: string
  tools: string[]
  /** The one action's words (`Link WhatsApp`): it opens the steps. */
  action: string
  /** The README the steps come from, repo-relative. */
  guide: string
  steps: string[]
  /** What it does once connected and what its adapter last said (absent: none). */
  facts?: ConnectionFact[]
}

/** One labeled fact on a row: `Sources` says `3 feeds: …`. */
export type ConnectionFact = { label: string; says: string }

/** Where the rows come from: the gateway on this Mac, its last word (stale), or none (the gateway is elsewhere). */
export type ConnectionsSource = 'this_mac' | 'stale' | 'elsewhere'

export type ConnectionsView = {
  source: ConnectionsSource
  rows: ConnectionRow[]
  /** Connectors waiting on the person (not set up, or not healthy). */
  left: number
  all_set: boolean
  summary: string
}

/** A row's tone: on, waiting on the person, broken, or switched off by choice. */
export type ConnectionTone = 'on' | 'wait' | 'off' | 'quiet'

export function connectionTone(state: string): ConnectionTone {
  if (state === 'ok') return 'on'
  if (state === 'not_set_up') return 'wait'
  if (state === 'degraded') return 'off'
  return 'quiet'
}

const STATUS_WORDS: Readonly<Record<string, string>> = {
  ok: 'Connected',
  not_set_up: 'Not set up',
  degraded: 'Not healthy',
  off: 'Switched off',
}

/** The status word (a state newer than this build reads as itself). */
export function connectionStatus(state: string): string {
  if (typeof state !== 'string') return ''
  return Object.hasOwn(STATUS_WORDS, state) ? STATUS_WORDS[state] : sanitizeUiText(state)
}

/** Waiting on the person: not set up, or set up and not healthy (a connector switched off is a choice). */
export function connectionWaiting(row: Pick<ConnectionRow, 'state'>): boolean {
  const state = ownProp(row, 'state')
  return state === 'not_set_up' || state === 'degraded'
}

/** A step's text in parts: code spans (between backticks) apart from words, so the page draws them as code. */
export function stepParts(step: string): Array<{ code: boolean; text: string }> {
  if (typeof step !== 'string') return []
  return step
    .split('`')
    .map((text, index) => ({ code: index % 2 === 1, text }))
    .filter((part) => part.text.length > 0)
}

/** The census shapes the join reads (structural, so this package needs no protocol import). */
export type CensusRowLike = { id: string; label: string; state: string; why?: string; next_step?: string }
export type CensusConnectionLike = {
  id: string
  unlocks: string
  tools: string[]
  action: string
  guide: string
  steps: string[]
  facts?: ConnectionFact[]
}

function indexCensusRows(rows: unknown): Map<string, CensusRowLike> {
  const rowById = new Map<string, CensusRowLike>()
  if (!Array.isArray(rows)) return rowById
  for (const candidate of denseOwn(rows)) {
    const id = ownProp(candidate, 'id')
    if (candidate !== null && typeof candidate === 'object' && typeof id === 'string' && !rowById.has(id)) {
      rowById.set(id, candidate)
    }
  }
  return rowById
}

function sanitizeFacts(raw: unknown): ConnectionFact[] {
  if (!Array.isArray(raw)) return []
  const out: ConnectionFact[] = []
  for (const fact of denseOwn(raw)) {
    if (fact !== null && typeof fact === 'object') {
      out.push({ label: sanitizeUiText(ownProp(fact, 'label')), says: sanitizeUiText(ownProp(fact, 'says')) })
    }
  }
  return out
}

function sanitizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return denseOwn(raw).map((entry) => sanitizeUiText(entry))
}

function buildConnectionRow(connection: CensusConnectionLike, row: CensusRowLike): ConnectionRow {
  const why = sanitizeUiText(ownProp(row, 'why'))
  const nextStep = sanitizeUiText(ownProp(row, 'next_step'))
  const facts = sanitizeFacts(ownProp(connection, 'facts'))
  return {
    id: sanitizeUiText(ownProp(connection, 'id')),
    label: sanitizeUiText(ownProp(row, 'label')),
    state: sanitizeUiText(ownProp(row, 'state')),
    ...(why ? { why } : {}),
    ...(nextStep ? { next_step: nextStep } : {}),
    unlocks: sanitizeUiText(ownProp(connection, 'unlocks')),
    tools: sanitizeStringList(ownProp(connection, 'tools')),
    action: sanitizeUiText(ownProp(connection, 'action')),
    guide: sanitizeUiText(ownProp(connection, 'guide')),
    steps: sanitizeStringList(ownProp(connection, 'steps')),
    ...(facts.length > 0 ? { facts } : {}),
  }
}

/** The Admin's rows: each census connection joined with its row, in the connections' order (one without a row is left out). */
export function connectionsFromCensus(census: { rows: CensusRowLike[]; connections?: CensusConnectionLike[] }): ConnectionRow[] {
  if (census === null || typeof census !== 'object') return []
  const rowById = indexCensusRows(ownProp(census, 'rows'))
  const rawConnections = ownProp(census, 'connections')
  const connections = Array.isArray(rawConnections) ? denseOwn(rawConnections) : []
  const out: ConnectionRow[] = []
  for (const connection of connections) {
    const id = ownProp(connection, 'id')
    if (connection === null || typeof connection !== 'object' || typeof id !== 'string') continue
    const row = rowById.get(id)
    if (row) out.push(buildConnectionRow(connection, row))
  }
  return out
}

/** "2 of 6 connected · 3 waiting on you" (the Admin's line; the Glyph's page says the record's summary). */
export function connectionsSummary(rows: readonly ConnectionRow[]): string {
  const dense = denseOwn(rows).filter((row) => row !== null && typeof row === 'object')
  if (dense.length === 0) return 'No connector is registered on this gateway.'
  const connected = dense.filter((row) => ownProp(row, 'state') === 'ok').length
  const waiting = dense.filter(connectionWaiting).length
  const parts = [`${connected} of ${dense.length} connected`]
  if (waiting > 0) parts.push(`${waiting} waiting on you`)
  return parts.join(' · ')
}
