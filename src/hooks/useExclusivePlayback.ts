import { useLayoutEffect } from 'react';
import type { VideoPlayer } from 'expo-video';

/** Every mounted player that takes part in exclusive playback. */
const players = new Set<VideoPlayer>();

/**
 * Keeps at most one of the app's players audible: the moment `player` starts
 * playing, every other registered player is paused.
 *
 * Pausing on unmount (usePauseOnUnmount) only covers players that leave the
 * tree. Two players can still both be live and playing: a viewer page whose
 * `active` flag did not flip (a swipe that settles without a momentum end),
 * two voice fields played one after the other, or a page that starts while
 * another clip is still sounding. This enforces the invariant itself rather
 * than each path that could break it.
 *
 * A layout effect, so the listener comes off before useVideoPlayer's passive
 * cleanup releases the player.
 */
export function useExclusivePlayback(player: VideoPlayer): void {
  useLayoutEffect(() => {
    players.add(player);
    const sub = player.addListener('playingChange', ({ isPlaying }) => {
      if (isPlaying) pauseAllExcept(player);
    });
    return () => {
      sub.remove();
      players.delete(player);
    };
  }, [player]);
}

function pauseAllExcept(keep: VideoPlayer): void {
  for (const other of players) {
    if (other === keep) continue;
    try {
      other.pause();
    } catch {
      // Released behind our back: it can no longer play, drop it.
      players.delete(other);
    }
  }
}
