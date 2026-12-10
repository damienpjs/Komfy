/**
 * One photo picked in the phone's library and uploaded to the root of
 * ComfyUI's input folder, with every refusal explained on the spot: no
 * library access, a HEIC that slipped through the JPEG conversion (cf.
 * utils/imageUpload), a file over the upload limit, a failed upload.
 *
 * Shared by the image field (straight from Photos) and the media picker
 * (its Photos chip, beside the server's files).
 */

import * as ImagePicker from 'expo-image-picker';
import type { TFunction } from 'i18next';
import { Alert } from 'react-native';
import { createClient } from '../api/client';
import { PICK_FOR_UPLOAD, uploadName } from './imageUpload';
import { isHeif } from './media';

/**
 * Guard against filling up the output volume: locally reject an upload
 * that is too heavy before sending it. (Robust protection would live on
 * the server; this at least prevents accidents from the app.)
 */
const MAX_UPLOAD_BYTES = 30 * 1024 * 1024; // 30 MB

/**
 * Lets the user pick a photo, then uploads it. `onUploadStart` fires once
 * the photo is accepted, when the (possibly long) upload begins.
 *
 * @returns the server-side name in the input folder, or null when the pick
 *   was cancelled or refused (the alert is already shown).
 */
export async function pickAndUploadPhoto(
  serverUrl: string,
  t: TFunction,
  onUploadStart?: () => void,
): Promise<string | null> {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    Alert.alert(t('imageInput.accessDenied'), t('imageInput.accessDeniedBody'));
    return null;
  }
  const result = await ImagePicker.launchImageLibraryAsync(PICK_FOR_UPLOAD);
  if (result.canceled || !result.assets[0]) return null;

  const asset = result.assets[0];
  if (isHeif(asset.fileName ?? asset.uri, asset.mimeType)) {
    Alert.alert(t('imageInput.heic'), t('imageInput.heicBody'));
    return null;
  }
  if (asset.fileSize != null && asset.fileSize > MAX_UPLOAD_BYTES) {
    Alert.alert(
      t('imageInput.tooLarge'),
      t('imageInput.tooLargeBody', {
        size: (asset.fileSize / 1024 / 1024).toFixed(1),
        limit: MAX_UPLOAD_BYTES / 1024 / 1024,
      }),
    );
    return null;
  }

  onUploadStart?.();
  try {
    const uploaded = await createClient(serverUrl).uploadImage(
      asset.uri,
      uploadName(asset, 'komfy_input', 'jpg'),
    );
    return uploaded.name;
  } catch (e) {
    Alert.alert(t('imageInput.uploadFailed'), e instanceof Error ? e.message : String(e));
    return null;
  }
}
