/**
 * Vigil's button: a thin wrapper with our variants and sizes.
 * Built on headless `Button` from `effect/ui/kit` and styled with Vigil CSS tokens.
 */
import { Button as KitButton, type ButtonElement, type ButtonProps } from 'effect/ui/kit';

type ButtonVariant = 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive';
type ButtonSize = 'default' | 'sm' | 'lg' | 'icon';

const BUTTON_VARIANTS: ReadonlySet<string> = new Set<ButtonVariant>([
  'default',
  'secondary',
  'outline',
  'ghost',
  'destructive',
]);
const BUTTON_SIZES: ReadonlySet<string> = new Set<ButtonSize>(['default', 'sm', 'lg', 'icon']);

interface KitButtonProps extends ButtonProps {
  readonly variant?: ButtonVariant | undefined;
  readonly size?: ButtonSize | undefined;
}

interface ButtonOptions<Msg, R = never> {
  readonly element?: ButtonElement<Msg, R> | undefined;
  readonly props?: KitButtonProps | undefined;
  readonly onPress?: NoInfer<Msg> | undefined;
}

export function Button<Msg, R = never>(
  h: { readonly button: ButtonElement<Msg> },
  options: ButtonOptions<Msg, R> = {},
): ButtonElement<Msg, R> {
  const { variant: rawVariant, size: rawSize, ...kitProps } = options.props ?? {};
  const variant: ButtonVariant = rawVariant && BUTTON_VARIANTS.has(rawVariant) ? rawVariant : 'default';
  const size: ButtonSize = rawSize && BUTTON_SIZES.has(rawSize) ? rawSize : 'default';
  return KitButton(h, {
    element: options.element,
    props: kitProps,
    onPress: options.onPress,
  })
    .class('vui-btn', `vui-btn--${variant}`, `vui-btn--size-${size}`)
    .attrs({
      'data-slot': 'button',
      'data-variant': variant,
      'data-size': size,
    });
}
