export type PlaybackTimeline = {
  key: string;
  duration: number;
  position: number;
  seekable: boolean;
};

export function seekTarget(duration: number, position: number): number | null {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return null;
  return Math.max(0, Math.min(duration, position));
}

/** Unknown duration/position is not progress. Unsupported providers are read-only. */
export function playbackTimeline(key: string, duration: number, position: number | undefined, seekable: boolean): PlaybackTimeline | null {
  if (!key || position === undefined || position < 0) return null;
  const actual = seekTarget(duration, position);
  return actual === null ? null : { key, duration, position: actual, seekable };
}

export function timelineSeek(timeline: PlaybackTimeline | null | undefined, requested: number): number | null {
  return timeline?.seekable ? seekTarget(timeline.duration, requested) : null;
}

export function timelineJump(timeline: PlaybackTimeline | null | undefined, direction: -1 | 1): number | null {
  return timeline ? timelineSeek(timeline, timeline.position + direction * 10) : null;
}

export function timelineTime(seconds: number): string {
  const count = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = Math.floor(count / 3600);
  const minutes = Math.floor(count / 60) % 60;
  const remainder = String(count % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${remainder}` : `${minutes}:${remainder}`;
}

export function sameLocalTrack(expected: string | undefined, current: string | undefined): boolean {
  return !!expected && expected === current;
}
