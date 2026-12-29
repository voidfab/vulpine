import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** The same small tolerance as the conversation drawer: reading above it pauses follow. */
const FOLLOW_SLOP_PX = 24;

/**
 * Follow a conversation only while the reader is at its end. `revision` is the immutable log (or other content
 * identity); ResizeObserver also handles a panel, font or viewport changing height after React's commit.
 * Neither streaming nor a resize writes scrollTop while history is being read. No smooth scrolling or focus moves.
 */
export function useConversationFollow(revision: unknown, liveCaption = '', panel?: unknown) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const followLive = useRef(true);
  const lastFollowTop = useRef<number | null>(null);
  const [following, setFollowing] = useState(true);

  const followIfLive = useCallback(() => {
    const scroller = scrollerRef.current;
    if (scroller && followLive.current) {
      scroller.scrollTop = scroller.scrollHeight;
      lastFollowTop.current = scroller.scrollTop;
    }
  }, []);

  const onScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const scrollHeight = Number.isFinite(scroller.scrollHeight) ? scroller.scrollHeight : 0;
    const clientHeight = Number.isFinite(scroller.clientHeight) ? scroller.clientHeight : 0;
    const scrollTop = Number.isFinite(scroller.scrollTop) ? scroller.scrollTop : 0;
    // A queued scroll from our write can arrive after content grows, before ResizeObserver delivers.
    // Only that unchanged (or browser-clamped) position is automatic; a real upward move still detaches.
    const automaticTop = lastFollowTop.current === null ? null : Math.min(lastFollowTop.current, Math.max(0, scrollHeight - clientHeight));
    if (followLive.current && scrollTop === automaticTop) {
      followIfLive();
      return;
    }
    lastFollowTop.current = null;
    const nearEnd = scrollHeight - clientHeight - scrollTop <= FOLLOW_SLOP_PX;
    followLive.current = nearEnd;
    setFollowing(nearEnd);
  }, [followIfLive]);

  const jumpToLatest = useCallback(() => {
    followLive.current = true;
    setFollowing(true);
    followIfLive();
  }, [followIfLive]);

  useLayoutEffect(followIfLive, [revision, liveCaption, panel, followIfLive]);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!scroller || !content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(followIfLive);
    observer.observe(scroller);
    observer.observe(content);
    return () => observer.disconnect();
  }, [followIfLive]);

  return { scrollerRef, contentRef, following, onScroll, jumpToLatest };
}
