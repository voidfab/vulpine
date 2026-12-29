import { useEffect, useRef } from 'react';
import { Effect } from 'effect';
import type { Component, View } from 'effect/ui';
import type { BrowserHost, Html } from 'effect/ui/html';
import { mountEffectUi, type EffectUiMountHandle } from './mount';
import './vigilUi.css';

interface EffectUiMountProps<
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  V extends View.Elements,
> {
  readonly component: Component.Members<Name, Props, Model, Msg, Events, never | Html.Host, V, any> &
    BrowserHost.HtmlRoot<V>;
  readonly props: Props;
  readonly options?: BrowserHost.MountOptions<V, never, Events> | undefined;
  readonly className?: string | undefined;
  readonly 'aria-label'?: string | undefined;
}

export function EffectUiMount<
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  V extends View.Elements,
>({
  component,
  props,
  options,
  className,
  'aria-label': ariaLabel,
}: EffectUiMountProps<Name, Props, Model, Msg, Events, V>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<EffectUiMountHandle<Props, Msg> | null>(null);
  const latestPropsRef = useRef(props);
  const onEmitRef = useRef(options?.onEmit);

  latestPropsRef.current = props;
  onEmitRef.current = options?.onEmit;

  const mountKey = options?.key;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handle = mountEffectUi(component, Effect.succeed(latestPropsRef.current), container, {
      key: mountKey,
      onEmit: (event) => {
        onEmitRef.current?.(event);
      },
    });
    handleRef.current = handle;

    return () => {
      if (handleRef.current === handle) {
        handleRef.current = null;
      }
      void handle.unmount();
    };
  }, [component, mountKey]);

  useEffect(() => {
    handleRef.current?.setProps(props);
  }, [props]);

  return (
    <div
      ref={containerRef}
      className={className ? `vui-mount ${className}` : 'vui-mount'}
      aria-label={ariaLabel}
    />
  );
}
