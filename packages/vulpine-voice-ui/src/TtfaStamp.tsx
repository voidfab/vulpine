import { ttfaMs } from './ttfa';

export type TtfaStampProps = {
  vadStopMs: number | null;
  firstAudioMs: number | null;
  className?: string;
};

export function TtfaStamp({ vadStopMs, firstAudioMs, className }: TtfaStampProps) {
  const ms = ttfaMs(vadStopMs, firstAudioMs);
  if (ms === null) return null;
  return (
    <span className={className} data-chrome="ttfa" data-ms={String(ms)}>
      {ms} ms
    </span>
  );
}
