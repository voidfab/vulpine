import type { VigilPhase } from './services/gatewayClient'
import { MicrophoneStartCoordinator } from './microphoneStartCoordinator'

export type VigilMicrophoneStartOutcome =
  | { kind: 'refused' }
  | { kind: 'retired' }
  | { kind: 'started' }
  | { kind: 'false_start' }
  | { kind: 'cancelled' }
  // `name` is the browser's error name (NotAllowedError, NotFoundError, ...), so a denial can hold push to talk
  | { kind: 'failed'; error: string; name?: string }

export type VigilMicrophoneUiState = {
  phase: VigilPhase
  /** Gateway/link errors are not owned by physical capture. */
  error: string | null
  captureError: string | null
  captureActive: boolean
  pttActive: boolean
}

export function applyVigilMicrophoneStartSettlement(
  current: VigilMicrophoneUiState,
  outcome: VigilMicrophoneStartOutcome,
  manualMode: boolean,
): VigilMicrophoneUiState {
  if (outcome.kind === 'refused' || outcome.kind === 'retired') {
    return current
  }
  if (outcome.kind === 'failed') {
    return {
      ...current,
      captureError: outcome.error,
      captureActive: false,
      pttActive: false,
    }
  }
  if (outcome.kind === 'started') {
    return {
      ...current,
      captureError: null,
      captureActive: true,
      pttActive: manualMode,
    }
  }
  return {
    ...current,
    captureActive: false,
    pttActive: false,
  }
}

function safeCaptureErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null) {
    try {
      if ('message' in error) {
        const msg = Reflect.get(error, 'message')
        if (typeof msg === 'string') return msg
      }
    } catch {
      // REASON: Hostile error objects with throwing message getters must still settle cleanly.
    }
  }
  try {
    return String(error)
  } catch {
    // REASON: Hostile objects with throwing toString/Symbol.toPrimitive or null prototypes must still settle cleanly.
    return 'Microphone capture failed'
  }
}

export async function runVigilMicrophoneStart(input: {
  coordinator: MicrophoneStartCoordinator
  startGeneration: number
  currentGeneration: () => number
  /** Device discovery runs under the same ownership fence as capture startup. */
  prepare?: () => Promise<void>
  start: () => Promise<boolean>
  cancelledAfterStart?: () => boolean
}): Promise<VigilMicrophoneStartOutcome & { successorReason?: string; successorEpoch?: number }> {
  if (!input.coordinator.begin()) {
    return { kind: 'refused' }
  }
  let outcome: VigilMicrophoneStartOutcome = { kind: 'cancelled' }
  let successorReason: string | undefined
  let successorEpoch: number | undefined
  try {
    if (input.currentGeneration() === input.startGeneration && input.prepare) {
      await input.prepare()
    }
    if (input.currentGeneration() !== input.startGeneration) {
      outcome = { kind: 'retired' }
    } else {
      const started = await input.start()
      if (input.currentGeneration() !== input.startGeneration) {
        outcome = { kind: 'retired' }
      } else if (!started) {
        outcome = { kind: 'false_start' }
      } else if (input.cancelledAfterStart?.()) {
        outcome = { kind: 'cancelled' }
      } else {
        outcome = { kind: 'started' }
      }
    }
  } catch (error) {
    if (input.currentGeneration() !== input.startGeneration) {
      outcome = { kind: 'retired' }
    } else {
      let name: unknown
      try {
        name = typeof error === 'object' && error !== null && 'name' in error ? Reflect.get(error, 'name') : undefined
      } catch {
        // REASON: Hostile error objects with throwing name getters must still settle cleanly.
        name = undefined
      }
      outcome = {
        kind: 'failed',
        error: safeCaptureErrorMessage(error),
        ...(typeof name === 'string' ? { name } : {}),
      }
    }
  } finally {
    successorReason = input.coordinator.finish()
    if (successorReason !== undefined) {
      successorEpoch = input.coordinator.epoch
    }
  }
  return { ...outcome, successorReason, ...(successorEpoch !== undefined ? { successorEpoch } : {}) }
}
