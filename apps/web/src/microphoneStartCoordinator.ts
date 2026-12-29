export class MicrophoneStartCoordinator {
  private active = false;
  private pendingReason: string | undefined;
  private cancelEpoch = 0;

  get inFlight() {
    return this.active;
  }

  get epoch() {
    return this.cancelEpoch;
  }

  begin() {
    if (this.active) return false;
    this.active = true;
    return true;
  }

  requestSuccessor(reason: string) {
    if (!this.active) return true;
    this.pendingReason = reason;
    return false;
  }

  finish() {
    this.active = false;
    const reason = this.pendingReason;
    this.pendingReason = undefined;
    return reason;
  }

  cancelSuccessor() {
    this.pendingReason = undefined;
    this.cancelEpoch += 1;
  }

  isSuccessorCurrent(epoch: number) {
    return epoch === this.cancelEpoch;
  }
}
