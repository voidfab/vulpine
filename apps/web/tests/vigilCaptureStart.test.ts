import { describe, expect, test } from 'bun:test'

import {
  applyVigilMicrophoneStartSettlement,
  runVigilMicrophoneStart,
  type VigilMicrophoneUiState,
} from '../src/vigilCaptureStart'
import { micStreamerOptions, type MicDevice } from '../src/session/micChoice'
import { MicrophoneStartCoordinator } from '../src/microphoneStartCoordinator'
import { createMicrophoneTimerController } from '../src/session/gatewaySignals'
import { createVigilMicController } from '../src/session/vigilMicLifecycle'
import { createVigilSessionActions } from '../src/session/vigilSessionActions'
import {
  applyVigilSessionAdmitted,
  dispatchVigilBridgeEvent,
  haltActiveAudioForCooldown,
} from '../src/session/vigilSessionEvents'
import type { MicrophonePcmStreamer, StreamingAudioPlayer, VigilPhase } from '../src/services/gatewayClient'
import { testDouble } from './dom/harness'
import {
  applyStateAction,
  createVigilActionsContext,
  createVigilBridgeEventContext,
  createVigilClientDouble,
  createVigilMicContext,
  createTestMicFault,
  makePresenceEvent,
  makeSessionEvent,
} from './dom/sessionHarness'

function ui(phase: VigilMicrophoneUiState['phase'] = 'idle'): VigilMicrophoneUiState {
  return { phase, error: null, captureError: null, captureActive: false, pttActive: false }
}

const noop = () => {}

describe('Vigil capture start progress', () => {

  test('local denial and retry cannot replace a Gateway error or author its phase', () => {
    const gateway = { ...ui('armed'), error: 'Gateway refused request' };
    const denied = applyVigilMicrophoneStartSettlement(gateway, { kind: 'failed', error: 'Permission denied', name: 'NotAllowedError' }, false);
    expect(denied).toMatchObject({ phase: 'armed', error: 'Gateway refused request', captureError: 'Permission denied', captureActive: false });
    const recovered = applyVigilMicrophoneStartSettlement(denied, { kind: 'started' }, false);
    expect(recovered).toMatchObject({ phase: 'armed', error: 'Gateway refused request', captureError: null, captureActive: true });
  })

  test('actual device refresh discards a retired discovery and accepts the current one', async () => {
    const captureGeneration = { current: 1 }
    const micDevicesRef = { current: [] as MicDevice[] }
    const published: MicDevice[][] = []
    let release!: (devices: MicDevice[]) => void
    const controller = createVigilMicController(
      createVigilMicContext({
        captureGeneration,
        deviceRefreshSeq: { current: 0 },
        micDevicesRef,
        setMicDevices: applyStateAction(() => micDevicesRef.current, (devices) => {
          micDevicesRef.current = devices
          published.push(devices)
        }),
        enumerateDevices: () => new Promise<MicDevice[]>((resolve) => { release = resolve }),
      }),
    )
    const stale = controller.refreshMicDevices(1)
    captureGeneration.current = 2
    release([{ deviceId: 'retired', label: 'Old mic', kind: 'audioinput' }])
    await stale
    expect(micDevicesRef.current).toEqual([])
    expect(published).toEqual([])
    const current = controller.refreshMicDevices(2)
    const selected = [{ deviceId: 'selected', label: 'New mic', kind: 'audioinput' }]
    release(selected)
    await current
    expect(micDevicesRef.current).toEqual(selected)
    expect(published).toEqual([selected])
  })


  test('selected device channel and raw options reach the coordinated startup after discovery', async () => {
    let release!: (devices: MicDevice[]) => void
    const discovery = new Promise<MicDevice[]>((resolve) => { release = resolve })
    let devices: MicDevice[] = []
    let opened: ReturnType<typeof micStreamerOptions> | undefined
    const choice = { deviceId: 'old-id', deviceLabel: 'MIXER', inputChannel: 4, rawCapture: true }
    const pending = runVigilMicrophoneStart({
      coordinator: new MicrophoneStartCoordinator(), startGeneration: 1, currentGeneration: () => 1,
      prepare: async () => { devices = await discovery },
      start: async () => { opened = micStreamerOptions(choice, devices); return true },
    })
    expect(opened).toBeUndefined()
    release([{ deviceId: 'selected-id', label: 'MIXER mixer', kind: 'audioinput' }])
    expect((await pending).kind).toBe('started')
    expect(opened).toEqual({ deviceId: 'selected-id', inputChannel: 4, rawCapture: true })
  })

  test('cancelled discovery rejection preserves the successor UI and releases coordinator', async () => {
    let generation = 1
    const coordinator = new MicrophoneStartCoordinator()
    let reject!: (error: Error) => void
    const discovery = new Promise<void>((_resolve, fail) => { reject = fail })
    const pending = runVigilMicrophoneStart({
      coordinator, startGeneration: 1, currentGeneration: () => generation,
      prepare: () => discovery, start: async () => { throw new Error('must not open') },
    })
    generation += 1
    coordinator.cancelSuccessor()
    reject(new Error('device discovery failed late'))
    const outcome = await pending
    const current = { ...ui('error'), error: 'session refused' }
    expect(outcome.kind).toBe('retired')
    expect(outcome.successorReason).toBeUndefined()
    expect(applyVigilMicrophoneStartSettlement(current, outcome, false)).toBe(current)
    expect(coordinator.inFlight).toBe(false)
  })

  test('Vigil fences device discovery, every capture stop, refusal recovery, and presence phase isolation behaviorally', async () => {
    const captureGeneration = { current: 1 }
    const microphoneHeldByRefusal = { current: false }
    const listeningActive = { current: false }
    const pttActiveRef = { current: false }
    const micDevicesRef: { current: MicDevice[] } = { current: [] }
    const micFaultRef = { current: '' }
    const phaseRef: { current: VigilPhase } = { current: 'idle' }
    const coordinator = new MicrophoneStartCoordinator()
    const stopGenerations: number[] = []
    let startCalls = 0
    let enumCalls = 0
    let releaseEnum!: (devices: MicDevice[]) => void
    const autoStarts: string[] = []
    const phasesSet: VigilPhase[] = []
    const gatewayMic = testDouble<MicrophonePcmStreamer>({
      stop: () => { stopGenerations.push(captureGeneration.current) },
    })
    const client = createVigilClientDouble()
    const player = testDouble<StreamingAudioPlayer>({ stop: noop, unlock: noop })

    const micCtx = createVigilMicContext({
      deps: {
        bridge: { current: client },
        player: { current: player },
        phaseRef,
      },
      pttActiveRef,
      listeningActive,
      gatewayMic: { current: undefined },
      microphoneHeldByRefusal,
      microphoneStarts: { current: coordinator },
      captureGeneration,
      micDevicesRef,
      micFaultRef,
      setMicFault: createTestMicFault(micFaultRef),
      startCapture: async () => { startCalls += 1; return true },
      enumerateDevices: () => {
        enumCalls += 1
        return new Promise<MicDevice[]>((resolve) => { releaseEnum = resolve })
      },
    })
    const mic = createVigilMicController(micCtx)

    const pendingDiscovery = mic.startListening(false)
    expect(enumCalls).toBe(1)
    expect(startCalls).toBe(0)
    captureGeneration.current += 1
    releaseEnum([{ deviceId: 'stale', label: 'Stale Mic', kind: 'audioinput' }])
    await pendingDiscovery
    expect(startCalls).toBe(0)
    expect(micDevicesRef.current).toEqual([])

    const pendingStart = mic.startListening(false)
    expect(enumCalls).toBe(2)
    releaseEnum([{ deviceId: 'mic-1', label: 'Desk Mic', kind: 'audioinput' }])
    await pendingStart
    expect(startCalls).toBe(1)
    expect(enumCalls).toBe(3)
    const genAfterStart = captureGeneration.current
    captureGeneration.current += 1
    releaseEnum([{ deviceId: 'late-post', label: 'Late Mic', kind: 'audioinput' }])
    await Promise.resolve()
    expect(micDevicesRef.current.map((d) => d.deviceId)).toEqual(['mic-1'])
    expect(captureGeneration.current).toBe(genAfterStart + 1)

    micCtx.gatewayMic.current = gatewayMic
    const beforeHoldGen = captureGeneration.current
    mic.holdMicrophone('gateway_mic_stopped_refused', { code: 'refused' }, 'held')
    expect(microphoneHeldByRefusal.current).toBe(true)
    expect(stopGenerations.at(-1)).toBe(beforeHoldGen + 1)
    await mic.startListening(false)
    mic.autoStartListening('while_held')
    expect(startCalls).toBe(1)

    const actionsCtx = createVigilActionsContext({
      pttActive: true,
      sessionId: 's1',
      bridge: { current: client },
      player: { current: player },
      gatewayMic: { current: gatewayMic },
      phaseRef,
      activeTurnId: { current: 't1' },
      listeningActive,
      microphoneStarts: { current: coordinator },
      microphoneHeldByRefusal,
      autoMicEnabledRef: { current: false },
      captureGeneration,
      autoStartListening: (reason: string) => { autoStarts.push(reason) },
      setPhase: noop,
    })
    const actions = createVigilSessionActions(actionsCtx)
    const verifyStopBumpsGen = (run: () => void) => {
      const beforeGen = captureGeneration.current
      const beforeStops = stopGenerations.length
      run()
      expect(stopGenerations.length).toBe(beforeStops + 1)
      expect(stopGenerations.at(-1)).toBeGreaterThan(beforeGen)
    }
    verifyStopBumpsGen(() => mic.stopCaptureForGate())
    verifyStopBumpsGen(() => {
      micCtx.gatewayMic.current = gatewayMic
      mic.chooseMic({ deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false })
      micCtx.gatewayMic.current = gatewayMic
    })
    verifyStopBumpsGen(() => actions.stopTalking())
    verifyStopBumpsGen(() => actions.interrupt())
    verifyStopBumpsGen(() => actions.newCall())
    verifyStopBumpsGen(() => haltActiveAudioForCooldown({
      activeTurnId: { current: 't2' },
      setListening: noop,
      captureGeneration,
      gatewayMic: { current: gatewayMic },
      player: { current: player },
      microphoneResumeNotBefore: { current: 0 },
    }))

    const eventCtx = createVigilBridgeEventContext({
      client,
      bridge: { current: client },
      player: { current: player },
      gatewayMic: { current: gatewayMic },
      state: { admittedSessionId: 's-old', observedFrom: '' },
      workspaceOverride: '',
      phaseRef,
      setPhase: applyStateAction(() => phaseRef.current, (next) => {
        phaseRef.current = next
        phasesSet.push(next)
      }),
      stopCaptureForGate: mic.stopCaptureForGate,
      micFaultRef,
      listeningActive,
      microphoneStarts: { current: coordinator },
      setListening: noop,
      captureGeneration,
      autoStartListening: (reason: string) => { autoStarts.push(reason) },
      holdMicrophone: mic.holdMicrophone,
      microphoneHeldByRefusal,
    })

    microphoneHeldByRefusal.current = true
    applyVigilSessionAdmitted(makeSessionEvent({ sessionId: 's-old', sessionName: 'Old', model: 'm1' }), eventCtx)
    expect(microphoneHeldByRefusal.current).toBe(true)
    expect(autoStarts).toEqual([])

    applyVigilSessionAdmitted(makeSessionEvent({ sessionId: 's-new', sessionName: 'New', model: 'm1' }), eventCtx)
    expect(microphoneHeldByRefusal.current).toBe(false)
    expect(autoStarts).toEqual(['session_confirmed'])

    await dispatchVigilBridgeEvent({ type: 'presence', presence: makePresenceEvent({ phase: 'speaking', reason: 'brain_tool_started' }) }, eventCtx)
    expect(phasesSet).toEqual([])
    expect(phaseRef.current).toBe('idle')
    await dispatchVigilBridgeEvent({ type: 'phase', phase: 'armed' }, eventCtx)
    expect(phasesSet).toEqual(['armed'])
  })


  test('device discovery cannot start a retired capture or consume its queued successor', async () => {
    const coordinator = new MicrophoneStartCoordinator()
    let generation = 1
    let release!: () => void
    const discovery = new Promise<void>((resolve) => { release = resolve })
    let starts = 0
    const pending = runVigilMicrophoneStart({
      coordinator, startGeneration: 1, currentGeneration: () => generation,
      prepare: () => discovery,
      start: async () => { starts += 1; return true },
    })
    generation += 1
    expect(coordinator.requestSuccessor('selected_device')).toBe(false)
    release()
    const outcome = await pending
    expect(starts).toBe(0)
    expect(outcome.kind).toBe('retired')
    expect(outcome.successorReason).toBe('selected_device')
    expect(coordinator.inFlight).toBe(false)
  })

  test('admitted idle and armed survive a successful mic start with no Gateway events', async () => {
    for (const admittedPhase of ['idle', 'armed'] as const) {
      const coordinator = new MicrophoneStartCoordinator()
      const outcome = await runVigilMicrophoneStart({
        coordinator,
        startGeneration: 1,
        currentGeneration: () => 1,
        start: async () => true,
      })
      const state = applyVigilMicrophoneStartSettlement(ui(admittedPhase), outcome, false)
      expect(outcome.kind).toBe('started')
      expect(state.phase).toBe(admittedPhase)
      expect(state.captureActive).toBe(true)
      expect(state.phase).not.toBe('connecting')
      expect(state.phase).not.toBe('listening')
    }
  })

  test('failure, false start, cancelled start, and stale retirement settle without listening or leftover connecting', async () => {
    const failed = await runVigilMicrophoneStart({
      coordinator: new MicrophoneStartCoordinator(),
      startGeneration: 1,
      currentGeneration: () => 1,
      start: async () => {
        throw new Error('permission denied')
      },
    })
    const failedState = applyVigilMicrophoneStartSettlement(ui('idle'), failed, false)
    expect(failedState.phase).toBe('idle')
    expect(failedState.captureError).toBe('permission denied')
    expect(failedState.error).toBeNull()
    expect(failedState.captureActive).toBe(false)
    expect(failedState.phase).not.toBe('listening')

    const falseStart = await runVigilMicrophoneStart({
      coordinator: new MicrophoneStartCoordinator(),
      startGeneration: 1,
      currentGeneration: () => 1,
      start: async () => false,
    })
    const falseState = applyVigilMicrophoneStartSettlement(ui('armed'), falseStart, false)
    expect(falseState.phase).toBe('armed')
    expect(falseState.captureActive).toBe(false)
    expect(falseState.phase).not.toBe('connecting')

    const cancelled = await runVigilMicrophoneStart({
      coordinator: new MicrophoneStartCoordinator(),
      startGeneration: 1,
      currentGeneration: () => 1,
      start: async () => true,
      cancelledAfterStart: () => true,
    })
    const cancelledState = applyVigilMicrophoneStartSettlement(ui('idle'), cancelled, false)
    expect(cancelledState.phase).toBe('idle')
    expect(cancelledState.captureActive).toBe(false)

    const retired = await runVigilMicrophoneStart({
      coordinator: new MicrophoneStartCoordinator(),
      startGeneration: 1,
      currentGeneration: () => 2,
      start: async () => true,
    })
    const retiredState = applyVigilMicrophoneStartSettlement(
      { ...ui('error'), error: 'link lost' },
      retired,
      false,
    )
    expect(retired.kind).toBe('retired')
    expect(retiredState.phase).toBe('error')
    expect(retiredState.error).toBe('link lost')
    expect(retiredState.phase).not.toBe('connecting')
  })

  test('Vigil startListening coordinates single in-flight start and settles capture without authoring Gateway phase', async () => {
    const coordinator = new MicrophoneStartCoordinator()
    const phaseRef: { current: VigilPhase } = { current: 'armed' }
    const listeningActive = { current: false }
    const pttActiveRef = { current: false }
    const micFaultRef = { current: '' }
    let micCaptureError: string | null = null
    let startCalls = 0
    let releaseStart!: (ok: boolean) => void
    const mic = createVigilMicController(
      createVigilMicContext({
        deps: { phaseRef },
        pttActiveRef,
        listeningActive,
        microphoneStarts: { current: coordinator },
        captureGeneration: { current: 1 },
        micDevicesRef: { current: [{ deviceId: 'm1', label: 'USB Mic', kind: 'audioinput' }] },
        micDevicesEnumeratedRef: { current: true },
        micFaultRef,
        setMicCaptureError: applyStateAction(() => micCaptureError, (v) => { micCaptureError = v }),
        setMicFault: createTestMicFault(micFaultRef),
        startCapture: () => {
          startCalls += 1
          return new Promise<boolean>((resolve) => { releaseStart = resolve })
        },
        enumerateDevices: async () => [{ deviceId: 'm1', label: 'USB Mic', kind: 'audioinput' }],
      }),
    )

    const first = mic.startListening(false)
    expect(coordinator.inFlight).toBe(true)
    const duplicate = mic.startListening(false)
    await duplicate
    expect(startCalls).toBe(1)

    releaseStart(true)
    await first
    expect(listeningActive.current).toBe(true)
    expect(micCaptureError).toBeNull()
    expect(phaseRef.current).toBe('armed')
  })

  test('pending success plus later armed keeps armed through production settlement', async () => {
    let generation = 1
    let release!: (value: boolean) => void
    const start = new Promise<boolean>((resolve) => {
      release = resolve
    })
    let state = ui('idle')
    const pending = runVigilMicrophoneStart({
      coordinator: new MicrophoneStartCoordinator(),
      startGeneration: 1,
      currentGeneration: () => generation,
      start: () => start,
    })
    state = { ...state, phase: 'armed' }
    release(true)
    const outcome = await pending
    state = applyVigilMicrophoneStartSettlement(state, outcome, false)
    expect(outcome.kind).toBe('started')
    expect(state.phase).toBe('armed')
    expect(state.error).toBeNull()
    expect(state.captureActive).toBe(true)
  })

  test('pending success plus disconnect error does not restore captured idle', async () => {
    let generation = 1
    let release!: (value: boolean) => void
    const start = new Promise<boolean>((resolve) => {
      release = resolve
    })
    let state = ui('idle')
    const pending = runVigilMicrophoneStart({
      coordinator: new MicrophoneStartCoordinator(),
      startGeneration: 1,
      currentGeneration: () => generation,
      start: () => start,
    })
    generation += 1
    state = { ...state, phase: 'error', error: 'link lost' }
    release(true)
    const outcome = await pending
    state = applyVigilMicrophoneStartSettlement(state, outcome, false)
    expect(outcome.kind).toBe('retired')
    expect(state.phase).toBe('error')
    expect(state.error).toBe('link lost')
    expect(state.captureActive).toBe(false)
  })

  test('successful capture does not clear a retained error', async () => {
    const outcome = await runVigilMicrophoneStart({
      coordinator: new MicrophoneStartCoordinator(),
      startGeneration: 1,
      currentGeneration: () => 1,
      start: async () => true,
    })
    const state = applyVigilMicrophoneStartSettlement(
      { ...ui('idle'), error: 'stale transport' },
      outcome,
      false,
    )
    expect(outcome.kind).toBe('started')
    expect(state.error).toBe('stale transport')
    expect(state.phase).toBe('idle')
    expect(state.captureActive).toBe(true)
  })

  test('duplicate in-flight start is a no-op refusal and does not mutate successor capture', async () => {
    const coordinator = new MicrophoneStartCoordinator()
    let release!: (value: boolean) => void
    const start = new Promise<boolean>((resolve) => {
      release = resolve
    })
    const first = runVigilMicrophoneStart({
      coordinator,
      startGeneration: 1,
      currentGeneration: () => 1,
      start: () => start,
    })
    const duplicate = await runVigilMicrophoneStart({
      coordinator,
      startGeneration: 1,
      currentGeneration: () => 1,
      start: async () => true,
    })
    const successor = { ...ui('armed'), error: 'keep', captureActive: true, pttActive: true }
    const refused = applyVigilMicrophoneStartSettlement(successor, duplicate, true)
    expect(duplicate.kind).toBe('refused')
    expect(refused).toEqual(successor)
    release(true)
    const owned = await first
    expect(owned.kind).toBe('started')
  })

  test('thrown error after generation retirement does not overwrite successor state', async () => {
    let generation = 1
    let release!: (reason?: unknown) => void
    const start = new Promise<boolean>((_resolve, reject) => {
      release = reject
    })
    const pending = runVigilMicrophoneStart({
      coordinator: new MicrophoneStartCoordinator(),
      startGeneration: 1,
      currentGeneration: () => generation,
      start: () => start,
    })
    generation += 1
    const successor = { ...ui('armed'), error: 'gateway', captureActive: true, pttActive: false }
    release(new Error('permission denied'))
    const outcome = await pending
    const state = applyVigilMicrophoneStartSettlement(successor, outcome, false)
    expect(outcome.kind).toBe('retired')
    expect(state).toEqual(successor)
  })

  test('tla-ts regression: successorEpoch fences stale microtasks and hostile error.message settles failed', async () => {
    const coordinator = new MicrophoneStartCoordinator()
    let release!: (value: boolean) => void
    const pending = runVigilMicrophoneStart({
      coordinator,
      startGeneration: 1,
      currentGeneration: () => 1,
      start: () => new Promise<boolean>((resolve) => { release = resolve }),
    })
    expect(coordinator.requestSuccessor('audio_reset')).toBe(false)
    release(false)
    const outcome = await pending
    expect(outcome.successorReason).toBe('audio_reset')
    expect(outcome.successorEpoch).toBe(coordinator.epoch)
    coordinator.cancelSuccessor()
    expect(coordinator.isSuccessorCurrent(outcome.successorEpoch!)).toBe(false)

    const hostile = {
      get message(): string {
        throw new Error('hostile message getter')
      },
      toString(): string {
        throw new Error('hostile toString')
      },
    }
    const failed = await runVigilMicrophoneStart({
      coordinator,
      startGeneration: 2,
      currentGeneration: () => 2,
      start: async () => { throw hostile },
    })
    expect(failed.kind).toBe('failed')
    if (failed.kind === 'failed') expect(failed.error).toBe('Microphone capture failed')
    expect(coordinator.inFlight).toBe(false)

    let monoMs = 1_000
    let scheduledTimer: (() => void) | null = null
    const timers = createMicrophoneTimerController({
      now: () => monoMs,
      schedule: (fn) => {
        scheduledTimer = fn
        return () => { if (scheduledTimer === fn) scheduledTimer = null }
      },
    })
    const liveCoordinator = new MicrophoneStartCoordinator()
    const listeningActive = { current: false }
    const micFaultRef = { current: '' }
    const resumeNotBefore = { current: 0 }
    let controllerStarts = 0
    const mic = createVigilMicController(
      createVigilMicContext({
        listeningActive,
        microphoneResumeNotBefore: resumeNotBefore,
        microphoneStarts: { current: liveCoordinator },
        captureGeneration: { current: 1 },
        micDevicesRef: { current: [{ deviceId: 'm1', label: 'USB', kind: 'audioinput' }] },
        micDevicesEnumeratedRef: { current: true },
        micFaultRef,
        microphoneTimers: { current: timers },
        setMicFault: createTestMicFault(micFaultRef),
        startCapture: async () => {
          controllerStarts += 1
          return false
        },
        enumerateDevices: async () => [{ deviceId: 'm1', label: 'USB', kind: 'audioinput' }],
      }),
    )

    const queuedEpoch = liveCoordinator.epoch
    mic.settleListeningStart(
      { kind: 'cancelled', successorReason: 'audio_reset', successorEpoch: queuedEpoch },
      false,
      1,
    )
    liveCoordinator.cancelSuccessor()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(controllerStarts).toBe(0)

    resumeNotBefore.current = monoMs + 500
    mic.autoStartListening('cooldown_wait')
    expect(scheduledTimer).not.toBeNull()
    const capturedTimer = scheduledTimer!
    liveCoordinator.cancelSuccessor()
    monoMs += 500
    capturedTimer()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(controllerStarts).toBe(0)
    timers.dispose()
  })
})
