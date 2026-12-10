import { renderHook } from '@testing-library/react-native';
import type { VideoPlayer } from 'expo-video';
import { useExclusivePlayback } from '../useExclusivePlayback';

type Listener = (e: { isPlaying: boolean }) => void;

/** A player whose playingChange listeners can be fired by hand. */
function fakePlayer(pause: () => void = jest.fn()) {
  const listeners = new Set<Listener>();
  const player = {
    pause,
    addListener: jest.fn((_event: string, cb: Listener) => {
      listeners.add(cb);
      return { remove: () => listeners.delete(cb) };
    }),
  } as unknown as VideoPlayer;
  const startPlaying = () => listeners.forEach((cb) => cb({ isPlaying: true }));
  const stopPlaying = () => listeners.forEach((cb) => cb({ isPlaying: false }));
  return { player, startPlaying, stopPlaying, listenerCount: () => listeners.size };
}

it('pauses the other players when one starts', () => {
  const a = fakePlayer();
  const b = fakePlayer();
  const ha = renderHook(() => useExclusivePlayback(a.player));
  const hb = renderHook(() => useExclusivePlayback(b.player));

  b.startPlaying();
  expect(a.player.pause).toHaveBeenCalledTimes(1);
  expect(b.player.pause).not.toHaveBeenCalled();

  a.startPlaying();
  expect(b.player.pause).toHaveBeenCalledTimes(1);

  ha.unmount();
  hb.unmount();
});

it('does nothing when a player stops', () => {
  const a = fakePlayer();
  const b = fakePlayer();
  const ha = renderHook(() => useExclusivePlayback(a.player));
  const hb = renderHook(() => useExclusivePlayback(b.player));

  b.stopPlaying();
  expect(a.player.pause).not.toHaveBeenCalled();

  ha.unmount();
  hb.unmount();
});

it('forgets an unmounted player', () => {
  const a = fakePlayer();
  const b = fakePlayer();
  const ha = renderHook(() => useExclusivePlayback(a.player));
  const hb = renderHook(() => useExclusivePlayback(b.player));

  ha.unmount();
  expect(a.listenerCount()).toBe(0);
  b.startPlaying();
  expect(a.player.pause).not.toHaveBeenCalled();

  hb.unmount();
});

it('skips a player that was released behind its back', () => {
  const released = fakePlayer(
    jest.fn(() => {
      throw new Error('Native shared object not found');
    }),
  );
  const b = fakePlayer();
  const hr = renderHook(() => useExclusivePlayback(released.player));
  const hb = renderHook(() => useExclusivePlayback(b.player));

  expect(() => b.startPlaying()).not.toThrow();
  b.startPlaying();
  // Dropped after the first failure: not tried again.
  expect(released.player.pause).toHaveBeenCalledTimes(1);

  hr.unmount();
  hb.unmount();
});
