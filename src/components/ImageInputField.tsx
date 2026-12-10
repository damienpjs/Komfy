/**
 * Form input image field: pick from the phone's photo library → immediate
 * upload to /upload/image (ComfyUI input folder) → the value becomes the
 * server-side filename (patched into LoadImage).
 * Preview served via /view?type=input (also works for a remix prefill).
 *
 * With `serverPick`, a tap opens the media picker instead, like the video
 * field: any image of the server (output or input root, the value annotated
 * for the output folder), or a photo from the library through its Photos
 * chip.
 */

import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Pressable,
  Text,
  View,
} from 'react-native';
import { createClient } from '../api/client';
import { useSettings } from '../store/settings';
import { listingPath, loaderValue, parseAnnotated } from '../utils/annotated';
import { pickAndUploadPhoto } from '../utils/photoUpload';
import { MIN_TOUCH_TARGET, radii, spacing, typography } from '../theme/tokens';
import { makeStyles, useTheme } from '../theme/theme';
import { MediaPickerSheet } from './MediaPickerSheet';

/**
 * /view URL of the picked picture: an upload (input folder) or a gallery
 * output sent here by "Use in" (annotated ` [output]`, cf. utils/annotated).
 */
function previewUrl(serverUrl: string, value: string): string {
  const ref = parseAnnotated(value);
  return createClient(serverUrl).viewUrl(ref.filename, ref.subfolder, ref.type);
}

interface Props {
  /** Server-side filename ('' = none). */
  value: string;
  onChange: (serverName: string) => void;
  /** Pick among the server's images too (media picker), not in Photos only. */
  serverPick?: boolean;
}

export function ImageInputField({ value, onChange, serverPick }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { t } = useTranslation();
  const serverUrl = useSettings((s) => s.serverUrl);
  const [uploading, setUploading] = useState(false);
  const [picking, setPicking] = useState(false);

  const pickPhoto = async () => {
    try {
      const name = await pickAndUploadPhoto(serverUrl, t, () => setUploading(true));
      if (name != null) onChange(name);
    } finally {
      setUploading(false);
    }
  };

  const pick = serverPick ? () => setPicking(true) : pickPhoto;

  const sheet = serverPick ? (
    <MediaPickerSheet
      visible={picking}
      kind="image"
      importPhotos
      title={t('mediaPicker.chooseImage')}
      current={value !== '' ? listingPath(value) : null}
      onClose={() => setPicking(false)}
      onPick={([path]) => {
        setPicking(false);
        if (path) onChange(loaderValue(path));
      }}
    />
  ) : null;

  if (value === '') {
    return (
      <>
        <Pressable
          style={({ pressed }) => [
            styles.emptyBtn,
            pressed && { backgroundColor: colors.surfacePressed },
            uploading && { opacity: 0.5 },
          ]}
          onPress={pick}
          disabled={uploading}
        >
          {uploading ? (
            <ActivityIndicator color={colors.accent} />
          ) : (
            <>
              <Ionicons name="image-outline" size={20} color={colors.accent} />
              <Text style={styles.emptyText}>{t('imageInput.choose')}</Text>
            </>
          )}
        </Pressable>
        {sheet}
      </>
    );
  }

  return (
    <>
      <View style={styles.filledRow}>
        <Image
          source={{ uri: previewUrl(serverUrl, value) }}
          style={styles.thumb}
          contentFit="cover"
          cachePolicy="disk"
        />
        <Text style={styles.filename} numberOfLines={2}>
          {parseAnnotated(value).filename}
        </Text>
        <View style={styles.actions}>
          <Pressable
            onPress={pick}
            disabled={uploading}
            hitSlop={8}
            style={({ pressed }) => [
              styles.iconBtn,
              pressed && { backgroundColor: colors.surfacePressed },
            ]}
          >
            {uploading ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Ionicons name="swap-horizontal" size={18} color={colors.accent} />
            )}
          </Pressable>
          <Pressable
            onPress={() => onChange('')}
            hitSlop={8}
            style={({ pressed }) => [
              styles.iconBtn,
              pressed && { backgroundColor: colors.surfacePressed },
            ]}
          >
            <Ionicons name="close" size={18} color={colors.textMuted} />
          </Pressable>
        </View>
      </View>
      {sheet}
    </>
  );
}

const useStyles = makeStyles((colors) => ({
  emptyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: 72,
    borderRadius: radii.md,
    borderColor: colors.border,
    borderWidth: 1,
    borderStyle: 'dashed',
    backgroundColor: colors.surface,
  },
  emptyText: {
    color: colors.accent,
    fontFamily: typography.uiSemiBold,
    fontSize: typography.sizes.sm,
  },
  filledRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.sm,
  },
  thumb: {
    width: 64,
    height: 64,
    borderRadius: radii.sm,
    backgroundColor: colors.bgElevated,
  },
  filename: {
    flex: 1,
    color: colors.text,
    fontFamily: typography.mono,
    fontSize: typography.sizes.xs,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.xs,
  },
  iconBtn: {
    width: MIN_TOUCH_TARGET - 8,
    height: MIN_TOUCH_TARGET - 8,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    borderColor: colors.border,
    borderWidth: 1,
  },
}));
