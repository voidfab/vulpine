import { describe, expect, test } from 'bun:test';
import * as browserSttModel from './tla/browserStt.tla';
import * as microphoneStartModel from './tla/microphoneStart.tla';
import * as playbackAuthorityModel from './tla/playbackAuthority.tla';
import * as reachDoorModel from './tla/reachDoorRenewal.tla';
import * as replyNoticeModel from './tla/replyNoticeSignals.tla';
import * as wakeLockModel from './tla/sessionWakeLock.tla';

function assertReachDoorInvariants() {
  expect(reachDoorModel.noPinDowngrade()).toBe(true);
  expect(reachDoorModel.noStaleReplyEpoch()).toBe(true);
  expect(reachDoorModel.noNonReplyDecoded()).toBe(true);
  expect(reachDoorModel.noStreamFallbackWedge()).toBe(true);
  expect(reachDoorModel.idleHasNoError()).toBe(true);
  expect(reachDoorModel.expiredHasError()).toBe(true);
  expect(reachDoorModel.singleActiveMutator()).toBe(true);
}

function assertReplyNoticeInvariants() {
  expect(replyNoticeModel.offNeverReportsActive()).toBe(true);
  expect(replyNoticeModel.onRequiresEndpointAndObservedSupported()).toBe(true);
  expect(replyNoticeModel.noActionWithoutNotice()).toBe(true);
  expect(replyNoticeModel.noStalePendingResumeWhenOff()).toBe(true);
  expect(replyNoticeModel.subscribingImpliesOnAndSupported()).toBe(true);
  expect(replyNoticeModel.moodAlwaysValid()).toBe(true);
  expect(replyNoticeModel.swListenerAbsentWhenDisposed()).toBe(true);
  expect(replyNoticeModel.noStaleClickAfterDispose()).toBe(true);
  expect(replyNoticeModel.samplerMatchesLivePlayer()).toBe(true);
  expect(replyNoticeModel.outputZeroWhenNotSpeakingOrNoPlayer()).toBe(true);
  expect(replyNoticeModel.noStaleSamplerWrite()).toBe(true);
}

function assertWakeLockInvariants() {
  expect(wakeLockModel.noUnreleasedSentinelLeak()).toBe(true);
  expect(wakeLockModel.noDoubleRequestWhilePending()).toBe(true);
  expect(wakeLockModel.noMutationOrTraceAfterDispose()).toBe(true);
  expect(wakeLockModel.noHiddenOrIdleHold()).toBe(true);
  expect(wakeLockModel.noRefusedTraceWhenIdle()).toBe(true);
  expect(wakeLockModel.noLostVisibleEdge()).toBe(true);
  expect(wakeLockModel.noStaleReleaseClobber()).toBe(true);
}

function assertBrowserSttInvariants() {
  expect(browserSttModel.noLeakedStreamOrRecorder()).toBe(true);
  expect(browserSttModel.noConcurrentRecorders()).toBe(true);
  expect(browserSttModel.noDoubleStopOnInactive()).toBe(true);
  expect(browserSttModel.noWedgedStartingFlag()).toBe(true);
  expect(browserSttModel.noStaleSendOrPostDisposeMutation()).toBe(true);
  expect(browserSttModel.recordingMatchesActiveRecorder()).toBe(true);
}

function assertPlaybackAuthorityInvariants() {
  expect(playbackAuthorityModel.singlePlaybackAuthority()).toBe(true);
  expect(playbackAuthorityModel.noStaleOrSupersededCallback()).toBe(true);
  expect(playbackAuthorityModel.noUnbindClobber()).toBe(true);
  expect(playbackAuthorityModel.disconnectAlwaysStopsOutput()).toBe(true);
  expect(playbackAuthorityModel.noPostDisposeSinkMutation()).toBe(true);
  expect(playbackAuthorityModel.stalledRequiresActiveLease()).toBe(true);
}

function assertMicrophoneStartInvariants() {
  expect(microphoneStartModel.noOverlappingMediaStreamLeak()).toBe(true);
  expect(microphoneStartModel.noWedgedSuccessorQueue()).toBe(true);
  expect(microphoneStartModel.noStaleStartSurvivesCancel()).toBe(true);
  expect(microphoneStartModel.listeningMatchesCapture()).toBe(true);
  expect(microphoneStartModel.singleInFlightStart()).toBe(true);
}

describe('offline parity for tla-ts Vigil session models', () => {
  test('reachDoorRenewal.tla.ts preserves all safety invariants across renewal, expiry, fallback, disconnect, and MEDIA_KIND_REPLY traces', () => {
    assertReachDoorInvariants();

    reachDoorModel.startCheckAndRenew(false);
    assertReachDoorInvariants();
    reachDoorModel.startApplyPinsFile();
    assertReachDoorInvariants();
    reachDoorModel.finishApplyPinsFile(3);
    assertReachDoorInvariants();
    reachDoorModel.finishCheckAndRenew('renew_v2');
    assertReachDoorInvariants();

    reachDoorModel.cooldownElapsed();
    reachDoorModel.tickClock();
    reachDoorModel.assessPins();
    reachDoorModel.togglePaired(false);
    reachDoorModel.togglePaired(true);
    reachDoorModel.resetCoordinator();
    assertReachDoorInvariants();

    reachDoorModel.requestStreamFallback();
    assertReachDoorInvariants();
    reachDoorModel.settleStreamFallback(false);
    assertReachDoorInvariants();
    reachDoorModel.requestStreamFallback();
    reachDoorModel.settleStreamFallback(true);
    assertReachDoorInvariants();

    reachDoorModel.controlAdvanceEpoch();
    reachDoorModel.receiveMedia('mic', 2);
    reachDoorModel.receiveMedia('reply', 0);
    reachDoorModel.receiveMedia('reply', 1);
    assertReachDoorInvariants();

    reachDoorModel.disconnectTransport();
    assertReachDoorInvariants();
    reachDoorModel.reconnectTransport();
    assertReachDoorInvariants();
  });

  test('replyNoticeSignals.tla.ts preserves mutual-exclusion and no-stale-notice invariants across capability, chip-tap, mood, barge-in, and clear traces', () => {
    assertReplyNoticeInvariants();

    replyNoticeModel.enableReplyNotice();
    replyNoticeModel.sessionStarted();
    replyNoticeModel.gatewayConnected(true);
    replyNoticeModel.receiveWebPushKey();
    assertReplyNoticeInvariants();

    replyNoticeModel.changeCapability('blocked');
    replyNoticeModel.gatewayConnected(true);
    assertReplyNoticeInvariants();
    replyNoticeModel.finishSubscribe('ep1');
    assertReplyNoticeInvariants();

    replyNoticeModel.changeCapability('supported');
    replyNoticeModel.startSpeakingAndNotify(1);
    replyNoticeModel.bargeIn();
    replyNoticeModel.startDisableReplyNotice();
    assertReplyNoticeInvariants();
    replyNoticeModel.finishDisableReplyNotice();
    assertReplyNoticeInvariants();

    replyNoticeModel.receiveChip('radio', 1, true);
    replyNoticeModel.tapChip(1);
    replyNoticeModel.receiveChip('mood', 2, false);
    replyNoticeModel.receiveChip('alarm', 2, false);
    replyNoticeModel.receiveChip('radio', 1, true);
    replyNoticeModel.clearChip(2);
    assertReplyNoticeInvariants();

    replyNoticeModel.reconnectStateSnapshot(false, true);
    assertReplyNoticeInvariants();
    replyNoticeModel.reconnectStateSnapshot(true, true);
    assertReplyNoticeInvariants();
    replyNoticeModel.reconnectStateSnapshot(false, false);
    assertReplyNoticeInvariants();

    replyNoticeModel.startRehydrate();
    replyNoticeModel.swMessageClick(false);
    replyNoticeModel.swMessageClick(true);
    replyNoticeModel.finishRehydrate(true, true);
    replyNoticeModel.syncPlaybackSampler(true, true);
    replyNoticeModel.tickPlaybackSampler(1, false);
    replyNoticeModel.tickPlaybackSampler(2, true);
    replyNoticeModel.syncPlaybackSampler(true, false);
    replyNoticeModel.rebindSession(true);
    assertReplyNoticeInvariants();

    replyNoticeModel.disposeCoordinator();
    replyNoticeModel.swMessageClick(false);
    replyNoticeModel.tickPlaybackSampler(1, false);
    assertReplyNoticeInvariants();
  });

  test('sessionWakeLock.tla.ts preserves sentinel-leak, double-request, visible-edge, and post-dispose invariants', () => {
    assertWakeLockInvariants();

    wakeLockModel.setActive(true, true);
    assertWakeLockInvariants();
    wakeLockModel.visibilityChange(false);
    wakeLockModel.settleRequest('live');
    assertWakeLockInvariants();
    wakeLockModel.visibilityChange(true);
    assertWakeLockInvariants();

    wakeLockModel.visibilityChange(false);
    wakeLockModel.visibilityChange(true);
    wakeLockModel.settleRequest('refused');
    assertWakeLockInvariants();

    wakeLockModel.settleRequest('already_released');
    assertWakeLockInvariants();
    wakeLockModel.visibilityChange(false);
    wakeLockModel.visibilityChange(true);
    wakeLockModel.settleRequest('add_listener_throws');
    assertWakeLockInvariants();

    wakeLockModel.visibilityChange(false);
    wakeLockModel.visibilityChange(true);
    wakeLockModel.settleRequest('live');
    assertWakeLockInvariants();
    wakeLockModel.setActive(false, false);
    wakeLockModel.setActive(true, true);
    wakeLockModel.settleRequest('live');
    assertWakeLockInvariants();
    wakeLockModel.staleReleaseEvent(1);
    wakeLockModel.staleReleaseEvent(2);
    wakeLockModel.systemRelease(1);
    wakeLockModel.systemRelease(2);
    assertWakeLockInvariants();

    wakeLockModel.visibilityChange(false);
    wakeLockModel.visibilityChange(true);
    wakeLockModel.settleRequest('live');
    wakeLockModel.dispose(true, false);
    wakeLockModel.lateVisibilityCallback();
    wakeLockModel.staleReleaseEvent(1);
    wakeLockModel.staleReleaseEvent(2);
    assertWakeLockInvariants();
  });

  test('browserStt.tla.ts preserves stream-leak, double-stop, remount-generation, and decode-fence invariants', () => {
    assertBrowserSttInvariants();

    browserSttModel.clickDictate(false);
    assertBrowserSttInvariants();
    browserSttModel.clickDictate(true);
    browserSttModel.settleGetUserMedia(1, 'refused');
    assertBrowserSttInvariants();
    browserSttModel.clickDictate(true);
    browserSttModel.settleGetUserMedia(2, 'start_throws');
    assertBrowserSttInvariants();

    browserSttModel.clickDictate(true);
    browserSttModel.settleGetUserMedia(1, 'ok');
    assertBrowserSttInvariants();
    browserSttModel.clickDictate(true);
    browserSttModel.clickDictate(true);
    browserSttModel.onRecorderStop(1, true);
    assertBrowserSttInvariants();
    browserSttModel.settleDecodeTranscribe();
    assertBrowserSttInvariants();

    browserSttModel.clickDictate(true);
    browserSttModel.settleGetUserMedia(2, 'ok');
    browserSttModel.bargeInCancel();
    browserSttModel.onRecorderError(2);
    assertBrowserSttInvariants();

    browserSttModel.clickDictate(true);
    browserSttModel.disposeUnmount();
    browserSttModel.remount();
    browserSttModel.clickDictate(true);
    browserSttModel.settleGetUserMedia(1, 'ok');
    browserSttModel.settleGetUserMedia(2, 'ok');
    assertBrowserSttInvariants();
    browserSttModel.onRecorderStop(2, true);
    browserSttModel.disposeUnmount();
    browserSttModel.settleDecodeTranscribe();
    assertBrowserSttInvariants();
  });

  test('playbackAuthority.tla.ts preserves single-authority, unbind-clobber, barge-in, disconnect-reset, and post-dispose invariants', () => {
    assertPlaybackAuthorityInvariants();

    playbackAuthorityModel.claimAuthority(1);
    playbackAuthorityModel.startPlayback(1);
    playbackAuthorityModel.deliverCallback(1, 'stalled');
    assertPlaybackAuthorityInvariants();
    playbackAuthorityModel.deliverCallback(1, 'finished');
    playbackAuthorityModel.deliverCallback(1, 'stopped');
    assertPlaybackAuthorityInvariants();

    playbackAuthorityModel.startPlayback(2);
    playbackAuthorityModel.bargeIn();
    assertPlaybackAuthorityInvariants();

    for (const mode of ['ok', 'no_reset', 'reset_throws', 'getter_throws'] as const) {
      playbackAuthorityModel.startPlayback(1);
      playbackAuthorityModel.disconnectReset(mode);
      assertPlaybackAuthorityInvariants();
    }

    playbackAuthorityModel.claimAuthority(2);
    playbackAuthorityModel.deliverCallback(1, 'playing');
    playbackAuthorityModel.yieldAuthority(1);
    assertPlaybackAuthorityInvariants();
    playbackAuthorityModel.deliverCallback(2, 'playing');
    playbackAuthorityModel.disposeSession();
    playbackAuthorityModel.deliverCallback(2, 'stopped');
    playbackAuthorityModel.yieldAuthority(2);
    assertPlaybackAuthorityInvariants();
  });

  test('microphoneStart.tla.ts preserves stream-leak, successor-queue, cancel-epoch, PTT, mute, disconnect, and remount invariants', () => {
    assertMicrophoneStartInvariants();

    microphoneStartModel.requestAutoStart(true);
    microphoneStartModel.disconnect();
    microphoneStartModel.fireResumeTimer();
    assertMicrophoneStartInvariants();

    microphoneStartModel.startRetry();
    microphoneStartModel.settleGetUserMedia(1, 'started');
    assertMicrophoneStartInvariants();
    microphoneStartModel.reconnectReady();
    microphoneStartModel.chooseMic();
    microphoneStartModel.finishPrepare(2, true);
    microphoneStartModel.settleGetUserMedia(2, 'false_start');
    microphoneStartModel.runQueuedMicrotask();
    assertMicrophoneStartInvariants();

    microphoneStartModel.finishPrepare(1, false);
    microphoneStartModel.startPtt();
    microphoneStartModel.settleGetUserMedia(2, 'cancelled_drain');
    microphoneStartModel.fireResumeTimer();
    microphoneStartModel.finishPrepare(1, true);
    microphoneStartModel.settleGetUserMedia(1, 'started');
    microphoneStartModel.startPtt();
    assertMicrophoneStartInvariants();
    microphoneStartModel.stopTalking();
    microphoneStartModel.startPtt();
    microphoneStartModel.settleGetUserMedia(2, 'failed');
    microphoneStartModel.interrupt();
    microphoneStartModel.toggleAutoMic();
    microphoneStartModel.toggleAutoMic();
    microphoneStartModel.unmount();
    microphoneStartModel.remount();
    assertMicrophoneStartInvariants();
  });
});
