# @voidfab/vulpine-motion

Four motion effects for React 19. React is the only dependency.

- `Counter`: a number whose digits roll to the next value. It takes a locale and `Intl.NumberFormat` options.
- `Spotlight`: a card lit from where the pointer is.
- `Threads`: a sheaf of drifting lines, drawn with WebGL.
- `Tilt`: a card that leans toward the pointer.

```tsx
import { Counter, Tilt } from '@voidfab/vulpine-motion';

export function Score({ points }: { points: number }) {
  return (
    <Tilt lean={8}>
      <Counter value={points} locale="en-US" />
    </Tilt>
  );
}
```

`bun test` runs the tests and `bun run typecheck:tsc` checks the types.

MIT OR Apache-2.0.
