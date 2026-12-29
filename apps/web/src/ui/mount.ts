import { Effect, Exit, Fiber, Scope } from 'effect';
import type { Component, Renderer, View } from 'effect/ui';
import { BrowserHost, type Html } from 'effect/ui/html';

const MAX_PENDING_MESSAGES = 256;

export interface EffectUiMountHandle<Props, Msg> {
  readonly setProps: (props: Props) => void;
  readonly send: (message: Msg) => void;
  readonly unmount: () => Promise<void>;
  readonly isMounted: () => boolean;
}

export function mountEffectUi<
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  V extends View.Elements,
>(
  component: Component.Members<Name, Props, Model, Msg, Events, never | Html.Host, V, any> &
    BrowserHost.HtmlRoot<V>,
  props: Component.PropsInput<Props, never, never>,
  container: Element,
  options?: BrowserHost.MountOptions<V, never, Events>,
): EffectUiMountHandle<Props, Msg> {
  const scope = Scope.makeUnsafe();
  let disposed = false;
  let root: Renderer.Root<Model, Msg, Props> | undefined;
  let pendingProps: { readonly value: Props } | undefined;
  const pendingMessages: Msg[] = [];
  let unmountPromise: Promise<void> | undefined;

  const fiber = Effect.runFork(
    BrowserHost.mountEffect(component, props, container, {
      head: false,
      ...options,
    }).pipe(
      Effect.tap((mounted) =>
        Effect.sync(() => {
          if (disposed) return;
          root = mounted;
          if (pendingProps !== undefined) {
            const next = pendingProps.value;
            pendingProps = undefined;
            mounted.setProps(next);
          }
          if (pendingMessages.length > 0) {
            const queued = pendingMessages.splice(0);
            for (const msg of queued) {
              if (disposed) break;
              mounted.send(msg);
            }
          }
        }),
      ),
      Scope.provide(scope),
      Effect.catchCause(() =>
        Effect.sync(() => {
          disposed = true;
          root = undefined;
          pendingProps = undefined;
          pendingMessages.length = 0;
        }).pipe(Effect.andThen(Scope.close(scope, Exit.void))),
      ),
    ),
  );

  return {
    setProps(nextProps: Props) {
      if (disposed) return;
      if (root !== undefined) {
        root.setProps(nextProps);
      } else {
        pendingProps = { value: nextProps };
      }
    },
    send(message: Msg) {
      if (disposed) return;
      if (root !== undefined) {
        root.send(message);
      } else {
        if (pendingMessages.length >= MAX_PENDING_MESSAGES) pendingMessages.shift();
        pendingMessages.push(message);
      }
    },
    isMounted() {
      return !disposed;
    },
    unmount() {
      if (unmountPromise !== undefined) return unmountPromise;
      disposed = true;
      root = undefined;
      pendingProps = undefined;
      pendingMessages.length = 0;
      unmountPromise = Effect.runPromise(
        Fiber.interrupt(fiber).pipe(
          Effect.ensuring(Scope.close(scope, Exit.void)),
          Effect.catchCause(() => Effect.void),
        ),
      );
      return unmountPromise;
    },
  };
}
