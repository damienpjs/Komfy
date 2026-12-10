import { useLayoutEffect } from 'react';
import type { VideoPlayer } from 'expo-video';

/**
 * Pauses `player` when its component unmounts.
 *
 * useVideoPlayer's release() does not stop playback on iOS: the native
 * AVPlayer only goes silent in its deinit, which runs once every native
 * reference (the VideoView included) has let go, sometimes seconds later.
 * A clip unmounted while playing (the viewer closing, a pager page leaving
 * the virtualization window) then keeps sounding over the next one.
 *
 * Layout-effect cleanups run before the passive ones, so the pause lands
 * while the player is still alive, before useVideoPlayer releases it.
 */
export function usePauseOnUnmount(player: VideoPlayer): void {
  useLayoutEffect(
    () => () => {
      try {
        player.pause();
      } catch {
        // Already released (source change): nothing left to pause.
      }
    },
    [player],
  );
}
