import * as ImagePicker from 'expo-image-picker';
import type { TFunction } from 'i18next';
import { Alert } from 'react-native';
import { createClient } from '../../api/client';
import { pickAndUploadPhoto } from '../photoUpload';

jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' },
}));
jest.mock('../../api/client', () => ({ createClient: jest.fn() }));

const t = ((key: string) => key) as unknown as TFunction;
const permission = ImagePicker.requestMediaLibraryPermissionsAsync as jest.Mock;
const library = ImagePicker.launchImageLibraryAsync as jest.Mock;
const uploadImage = jest.fn();

const picked = (asset: Record<string, unknown>) => ({
  canceled: false,
  assets: [{ uri: 'file:///tmp/IMG_1.jpg', fileName: 'IMG_1.jpg', mimeType: 'image/jpeg', ...asset }],
});

let alert: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (createClient as jest.Mock).mockReturnValue({ uploadImage });
  permission.mockResolvedValue({ granted: true });
});

describe('pickAndUploadPhoto', () => {
  it('uploads the picked photo and returns its server name', async () => {
    library.mockResolvedValue(picked({ fileSize: 1024 }));
    uploadImage.mockResolvedValue({ name: 'IMG_1_abc.jpg' });
    const onStart = jest.fn();

    await expect(pickAndUploadPhoto('http://srv', t, onStart)).resolves.toBe('IMG_1_abc.jpg');
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledWith('http://srv');
    expect(uploadImage).toHaveBeenCalledWith('file:///tmp/IMG_1.jpg', expect.stringMatching(/^IMG_1_.+\.jpg$/));
    expect(alert).not.toHaveBeenCalled();
  });

  it('explains a refused library access', async () => {
    permission.mockResolvedValue({ granted: false });
    await expect(pickAndUploadPhoto('http://srv', t)).resolves.toBeNull();
    expect(alert).toHaveBeenCalledWith('imageInput.accessDenied', 'imageInput.accessDeniedBody');
    expect(library).not.toHaveBeenCalled();
  });

  it('returns null on a cancelled pick, silently', async () => {
    library.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickAndUploadPhoto('http://srv', t)).resolves.toBeNull();
    expect(alert).not.toHaveBeenCalled();
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('refuses a HEIC that came through', async () => {
    library.mockResolvedValue(picked({ fileName: 'IMG_2.HEIC', mimeType: 'image/heic' }));
    await expect(pickAndUploadPhoto('http://srv', t)).resolves.toBeNull();
    expect(alert).toHaveBeenCalledWith('imageInput.heic', 'imageInput.heicBody');
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('refuses a photo over the upload limit before sending it', async () => {
    const onStart = jest.fn();
    library.mockResolvedValue(picked({ fileSize: 31 * 1024 * 1024 }));
    await expect(pickAndUploadPhoto('http://srv', t, onStart)).resolves.toBeNull();
    expect(alert).toHaveBeenCalledWith('imageInput.tooLarge', 'imageInput.tooLargeBody');
    expect(onStart).not.toHaveBeenCalled();
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('explains a failed upload', async () => {
    library.mockResolvedValue(picked({}));
    uploadImage.mockRejectedValue(new Error('413 Payload Too Large'));
    await expect(pickAndUploadPhoto('http://srv', t)).resolves.toBeNull();
    expect(alert).toHaveBeenCalledWith('imageInput.uploadFailed', '413 Payload Too Large');
  });
});
