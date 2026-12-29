import { ownProp, sanitizeUiText } from './textSanitize';

export type ConfirmationDecision = 'confirm' | 'cancel';

export type ConfirmationChoice = ConfirmationDecision | 'expired';

export type ConfirmationRenderStatus = 'streaming' | 'executable' | 'settled';

export type ConfirmationRecord = {
  id: string;
  expired: boolean;
  settled: ConfirmationDecision | null;
};

export type ConfirmationActionSpec = {
  name: string;
  path?: string;
  props?: object;
};

export type ConfirmationOptions = {
  expired?: boolean;
  streaming?: boolean;
  registrationAgentId?: string;
  runtimeAgentId?: string;
  attempt?: number;
  previousError?: string | null;
};

export type ConfirmationHandle = ConfirmationRecord & {
  streaming: boolean;
  aborted: boolean;
  registrationAgentId: string | null;
  runtimeAgentId: string | null;
  attempt: number;
  previousError: string | null;
  visualClose: () => void;
  ready: () => void;
  abort: () => void;
  decide: (decision: ConfirmationDecision) => ConfirmationChoice;
  expire: () => void;
  choice: Promise<ConfirmationChoice>;
};

export type ConfirmationRender = {
  status: ConfirmationRenderStatus;
  respond: ((decision: ConfirmationDecision) => ConfirmationChoice) | undefined;
  result: ConfirmationChoice | undefined;
  registrationAgentId: string | null;
  runtimeAgentId: string | null;
  attempt: number;
  previousError: string | null;
};

const MAX_CANONICAL_DEPTH = 64;

function canonical(value: unknown, active: Set<object> = new Set(), depth = 0): string {
  if (typeof value === 'bigint') {
    return JSON.stringify(`${value}n`);
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (depth >= MAX_CANONICAL_DEPTH) {
    return '"[MaxDepth]"';
  }
  if (active.has(value)) {
    return '"[Circular]"';
  }
  active.add(value);
  try {
    if (Array.isArray(value)) {
      const items: string[] = [];
      for (let i = 0; i < value.length; i += 1) {
        items.push(Object.hasOwn(value, i) ? canonical(value[i], active, depth + 1) : 'null');
      }
      return `[${items.join(',')}]`;
    }
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys
      .map((key) => {
        let item: unknown;
        try {
          item = Reflect.get(value, key);
        } catch {
          // REASON: Hostile getters on action props must not throw during content hashing.
          return `${JSON.stringify(key)}:"[Unreadable]"`;
        }
        return `${JSON.stringify(key)}:${canonical(item, active, depth + 1)}`;
      })
      .join(',')}}`;
  } finally {
    active.delete(value);
  }
}

function fnv1a64(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

export function confirmationActionId(spec: ConfirmationActionSpec): string {
  const rawName = ownProp(spec, 'name');
  const rawPath = ownProp(spec, 'path');
  const rawProps = ownProp(spec, 'props');
  const name = typeof rawName === 'string' ? rawName : '';
  const path = typeof rawPath === 'string' ? rawPath : '';
  const payload = `${name}|${path}|${canonical(rawProps ?? {})}`;
  return `vui:${fnv1a64(payload)}`;
}

function asOptions(expiredOrOptions: boolean | ConfirmationOptions = false): ConfirmationOptions {
  if (typeof expiredOrOptions === 'boolean') return { expired: expiredOrOptions };
  return expiredOrOptions !== null && typeof expiredOrOptions === 'object' ? expiredOrOptions : {};
}

function boundedAttempt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return 1;
  return Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER);
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' ? sanitizeUiText(value) : null;
}

export function createConfirmation(
  id: string,
  expiredOrOptions: boolean | ConfirmationOptions = false,
): ConfirmationHandle {
  const options = asOptions(expiredOrOptions);
  const expired = ownProp(options, 'expired') === true;
  const record: {
    id: string;
    expired: boolean;
    settled: ConfirmationDecision | null;
    streaming: boolean;
    aborted: boolean;
    registrationAgentId: string | null;
    runtimeAgentId: string | null;
    attempt: number;
    previousError: string | null;
  } = {
    id: typeof id === 'string' ? sanitizeUiText(id) : '',
    expired,
    settled: null,
    streaming: !expired && ownProp(options, 'streaming') === true,
    aborted: false,
    registrationAgentId: optionalText(ownProp(options, 'registrationAgentId')),
    runtimeAgentId: optionalText(ownProp(options, 'runtimeAgentId')),
    attempt: boundedAttempt(ownProp(options, 'attempt')),
    previousError: optionalText(ownProp(options, 'previousError')),
  };
  let resolveChoice: (value: ConfirmationChoice) => void = () => {};
  let rejectChoice: (reason: Error) => void = () => {};
  let finished = false;
  const choice = new Promise<ConfirmationChoice>((resolve, reject) => {
    resolveChoice = resolve;
    rejectChoice = reject;
  });

  function finish(value: ConfirmationChoice): void {
    if (finished) return;
    finished = true;
    resolveChoice(value);
  }

  function fail(reason: Error): void {
    if (finished) return;
    finished = true;
    rejectChoice(reason);
  }

  if (record.expired) finish('expired');

  const handle: ConfirmationHandle = {
    get id() {
      return record.id;
    },
    get expired() {
      return record.expired;
    },
    get settled() {
      return record.settled;
    },
    get streaming() {
      return record.streaming;
    },
    get aborted() {
      return record.aborted;
    },
    get registrationAgentId() {
      return record.registrationAgentId;
    },
    get runtimeAgentId() {
      return record.runtimeAgentId;
    },
    get attempt() {
      return record.attempt;
    },
    get previousError() {
      return record.previousError;
    },
    visualClose() {},
    ready() {
      record.streaming = false;
    },
    abort() {
      if (record.settled !== null || record.expired) return;
      record.expired = true;
      record.aborted = true;
      record.streaming = false;
      fail(new Error('Human-in-the-loop interaction aborted'));
    },
    expire() {
      if (record.settled !== null || record.expired) return;
      record.expired = true;
      record.streaming = false;
      finish('expired');
    },
    decide(decision: ConfirmationDecision) {
      if (record.expired) {
        finish('expired');
        return 'expired';
      }
      if (record.settled) return record.settled;
      const safeDecision: ConfirmationDecision = decision === 'confirm' ? 'confirm' : 'cancel';
      record.settled = safeDecision;
      record.streaming = false;
      finish(safeDecision);
      return safeDecision;
    },
    choice,
  };
  return handle;
}

export function confirmationRender(handle: ConfirmationHandle): ConfirmationRender {
  if (handle === null || typeof handle !== 'object' || Array.isArray(handle)) {
    return {
      status: 'settled',
      respond: undefined,
      result: 'expired',
      registrationAgentId: null,
      runtimeAgentId: null,
      attempt: 1,
      previousError: null,
    };
  }
  const rawSettled = ownProp(handle, 'settled');
  const settledDecision: ConfirmationDecision | null =
    rawSettled === 'confirm' || rawSettled === 'cancel' ? rawSettled : null;
  const expired = ownProp(handle, 'expired') === true;
  const streaming = ownProp(handle, 'streaming') === true;
  const settled = settledDecision !== null || expired;
  const decideFn = ownProp(handle, 'decide');
  const status: ConfirmationRenderStatus = settled
    ? 'settled'
    : streaming
      ? 'streaming'
      : 'executable';
  return {
    status,
    respond:
      status === 'executable' && typeof decideFn === 'function'
        ? (decision) => Reflect.apply(decideFn, handle, [decision])
        : undefined,
    result: settled ? (settledDecision ?? 'expired') : undefined,
    registrationAgentId: optionalText(ownProp(handle, 'registrationAgentId')),
    runtimeAgentId: optionalText(ownProp(handle, 'runtimeAgentId')),
    attempt: boundedAttempt(ownProp(handle, 'attempt')),
    previousError: optionalText(ownProp(handle, 'previousError')),
  };
}

function isLive(handle: ConfirmationHandle): boolean {
  return handle.settled === null && !handle.expired;
}

export type ConfirmationGate = {
  open(id: string, expiredOrOptions?: boolean | ConfirmationOptions): ConfirmationHandle;
  restart(): void;
  awaitChoice(spec: ConfirmationActionSpec): Promise<ConfirmationChoice>;
};

export function createConfirmationGate(): ConfirmationGate {
  let current: ConfirmationHandle | null = null;
  const open: ConfirmationGate['open'] = (id, expiredOrOptions = false) => {
    if (current && isLive(current)) return current;
    current = createConfirmation(id, expiredOrOptions);
    return current;
  };
  return {
    open,
    restart() {
      current?.expire();
      current = null;
    },
    awaitChoice(spec) {
      return open(confirmationActionId(spec)).choice;
    },
  };
}
