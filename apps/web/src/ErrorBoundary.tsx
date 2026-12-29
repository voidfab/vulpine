import { Component, type ErrorInfo, type ReactNode } from 'react';
import { cleanDisplayMultilineText, cleanDisplayText } from './displaySanitize';
import { useModalScope } from './useModalScope';

type ErrorBoundaryProps = {
  /** What failed, as the notice names it: "Operations", "Memory", a frame's label. */
  name: string;
  children: ReactNode;
  /** An overlay's boundary: the notice sits over the page, as the overlay did. */
  overlay?: boolean;
  /** The notice's button: an overlay's boundary closes the overlay; without one the button draws the children again. */
  onClose?: () => void;
  /** The button's word when `onClose` does more than close (a confirmation dialog's boundary denies); default "close". */
  closeLabel?: string;
};

function safeErrorMessage(error: Error): string {
  try {
    return typeof error.message === 'string' ? cleanDisplayMultilineText(error.message) : '';
  } catch {
    // REASON: A thrown Error with a poisoned message getter must still render cleanly.
    return '';
  }
}

function FaultNotice({ name, error, overlay, label, onDismiss }: {
  name: string; error: Error; overlay?: boolean; label: string; onDismiss: () => void;
}) {
  const dialogRef = useModalScope(onDismiss);
  const cleanName = cleanDisplayText(name) || 'Panel';
  const cleanMessage = safeErrorMessage(error);
  const cleanLabel = cleanDisplayText(label) || 'close';
  return <section ref={overlay ? dialogRef : undefined} className={overlay ? 'vigilFault vigilFaultOverlay' : 'vigilFault'} role="alert" data-boundary={cleanName}>
    <b>{cleanName} failed to draw</b>
    <code>{cleanMessage}</code>
    <button type="button" onClick={onDismiss}>{cleanLabel}</button>
  </section>;
}

/**
 * React unmounts the whole root when a render throws and nothing catches it, so one
 * panel reading a field the showcase's session lacked (Operations, on `codec.micDevices`) blanked the page.
 * Every overlay and every frame card of the showcase sits inside one of these: a panel that throws says what
 * failed and why, in its own place, and the rest of the page keeps drawing.
 *
 * main.tsx wraps each of its
 * overlays (Operations, Memory, Transcript, the two Herdr confirmations, the render panel): one that throws shows
 * "<name> failed to draw" in place and the frame under it keeps running. Its look is frames.css's `.vigilFault`.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    if (error instanceof Error) return { error };
    try {
      return { error: new Error(String(error)) };
    } catch {
      // REASON: A thrown value with a poisoned toString must still settle into a renderable Error.
      return { error: new Error('Unexpected render error') };
    }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`[vigil] ${this.props.name} failed to draw`, error, info.componentStack);
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { name, overlay, onClose, closeLabel } = this.props;
    const dismiss = () => {
      this.setState({ error: null });
      onClose?.();
    };
    return <FaultNotice name={name} error={error} overlay={overlay} label={onClose ? (closeLabel ?? 'close') : 'draw again'} onDismiss={dismiss} />;
  }
}
