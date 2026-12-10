import { renderHook } from '@testing-library/react-native';
import type { VideoPlayer } from 'expo-video';
import { usePauseOnUnmount } from '../usePauseOnUnmount';

const fakePlayer = (pause: () => void = jest.fn()) => ({ pause }) as unknown as VideoPlayer;

it('leaves a mounted player alone', () => {
  const player = fakePlayer();
  const { rerender } = renderHook(() => usePauseOnUnmount(player));
  rerender({});
  expect(player.pause).not.toHaveBeenCalled();
});

it('pauses the player on unmount', () => {
  const player = fakePlayer();
  const { unmount } = renderHook(() => usePauseOnUnmount(player));
  unmount();
  expect(player.pause).toHaveBeenCalledTimes(1);
});

it('pauses the previous player when it is replaced', () => {
  const first = fakePlayer();
  const second = fakePlayer();
  const { rerender } = renderHook(({ p }: { p: VideoPlayer }) => usePauseOnUnmount(p), {
    initialProps: { p: first },
  });
  rerender({ p: second });
  expect(first.pause).toHaveBeenCalledTimes(1);
  expect(second.pause).not.toHaveBeenCalled();
});

it('ignores a player that is already released', () => {
  const player = fakePlayer(() => {
    throw new Error('Native shared object not found');
  });
  const { unmount } = renderHook(() => usePauseOnUnmount(player));
  expect(() => unmount()).not.toThrow();
});
