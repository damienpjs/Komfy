/**
 * Picture of a still-image tile (Library grid, media picker): a small JPEG
 * made by the server (GET /komfy/thumb), about 25 times lighter than the
 * PNG itself. When the server cannot make one (no komfy-listing, or one older
 * than image thumbnails) the tile falls back to the full image, as before.
 */

import { Image, type ImageLoadEventData, type ImageStyle } from 'expo-image';
import { useState } from 'react';
import type { StyleProp } from 'react-native';

interface Props {
  /** Tile URL (useGallery.tileUrl): the server thumbnail, or the image itself. */
  uri: string;
  /** Full image URL (useGallery.viewUrl), shown when `uri` fails. */
  fallbackUri: string;
  /** Stable id of the image (its listing path): a recycled cell starts blank. */
  recyclingKey: string;
  style: StyleProp<ImageStyle>;
  onLoad?: (e: ImageLoadEventData) => void;
}

export function ImageThumb({ uri, fallbackUri, recyclingKey, style, onLoad }: Props) {
  // The URL that failed, not a flag: a recycled cell given another image
  // tries its thumbnail again.
  const [failed, setFailed] = useState<string | null>(null);
  const source = failed === uri ? fallbackUri : uri;

  return (
    <Image
      source={{ uri: source }}
      style={style}
      contentFit="cover"
      cachePolicy="disk"
      recyclingKey={recyclingKey}
      transition={100}
      onLoad={onLoad}
      onError={() => {
        if (source === uri && uri !== fallbackUri) setFailed(uri);
      }}
    />
  );
}
