/**
 * Library tab: the images the server produced, browsed straight from its
 * output folder over Tailscale (GalleryBrowser).
 */

import { View } from 'react-native';
import { GalleryBrowser } from '../../components/GalleryBrowser';
import { makeStyles } from '../../theme/theme';

export default function LibraryScreen() {
  const styles = useStyles();
  return (
    <View style={styles.container}>
      <GalleryBrowser />
    </View>
  );
}

const useStyles = makeStyles(() => ({
  container: {
    flex: 1,
  },
}));
