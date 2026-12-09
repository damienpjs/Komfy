/**
 * Informative note in a blue panel: something worth knowing before acting,
 * never a problem (warnings and errors keep their own colours). Used under a
 * workflow's description (manifest.notice).
 */

import { Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { makeStyles, useTheme } from '../theme/theme';
import { radii, spacing, typography } from '../theme/tokens';

export function InfoNote({ text }: { text: string }) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View style={styles.note}>
      <Svg width={18} height={18} viewBox="0 0 24 24" style={styles.icon}>
        <Circle cx={12} cy={12} r={9} stroke={colors.info} strokeWidth={2} fill="none" />
        <Path d="M12 11v6M12 7.5v.01" stroke={colors.info} strokeWidth={2} strokeLinecap="round" />
      </Svg>
      <Text style={styles.text}>{text}</Text>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.md - 2,
    borderRadius: radii.md,
    backgroundColor: colors.infoSoft,
  },
  icon: {
    marginTop: 1,
  },
  text: {
    flex: 1,
    color: colors.text,
    fontFamily: typography.ui,
    fontSize: typography.sizes.sm,
    lineHeight: 20,
  },
}));
