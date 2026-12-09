/**
 * One row of an engine screen (src/app/engine/[key].tsx): icon tile, name,
 * description, engine tag. A workflow whose requirements are missing on the
 * server (custom nodes, model files, cf. useAvailability) still opens: its
 * row says what is missing, POST /prompt stays the final judge.
 *
 * `CatalogGroup` is the rounded block the rows of one section sit in.
 */

import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import { radii, spacing, typography } from '../theme/tokens';
import { makeStyles, useTheme } from '../theme/theme';
import type { WorkflowAvailability } from '../workflows/requirements';
import { WorkflowIcon, type WorkflowIconKey } from './WorkflowIcon';

/** First missing requirement, for the one-line warning of a row. */
function firstMissing(check: WorkflowAvailability): string | undefined {
  return check.missingNodes[0] ?? check.missingValues[0]?.value;
}

function missingCount(check: WorkflowAvailability): number {
  return (
    check.missingNodes.length + new Set(check.missingValues.map((v) => v.value)).size
  );
}

interface Props {
  icon: WorkflowIconKey;
  name: string;
  description: string;
  engine?: string;
  /** Availability of the manifest the row opens; undefined = unknown. */
  check?: WorkflowAvailability;
  onPress: () => void;
}

export function CatalogRow({ icon, name, description, engine, check, onPress }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { t } = useTranslation();
  const unavailable = check != null && !check.ok;
  const missing = unavailable ? firstMissing(check) : undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={missing ? t('catalog.missing', { item: missing }) : undefined}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <View style={[styles.tile, unavailable && styles.tileOff]}>
        <WorkflowIcon
          name={icon}
          color={unavailable ? colors.textDisabled : colors.accent}
          knockout={unavailable ? colors.field : colors.accentSoft}
        />
      </View>
      <View style={styles.rowText}>
        <Text style={styles.rowName} numberOfLines={1}>
          {name}
        </Text>
        <Text
          style={[styles.rowDesc, missing != null && { color: colors.warning }]}
          numberOfLines={1}
        >
          {missing != null ? t('catalog.missing', { item: missing }) : description}
        </Text>
      </View>
      {unavailable && check ? (
        <Text style={[styles.tag, styles.tagWarn]}>
          {t('catalog.missingTag', { count: missingCount(check) })}
        </Text>
      ) : engine ? (
        <Text style={styles.tag}>{engine}</Text>
      ) : null}
    </Pressable>
  );
}

export function CatalogGroup({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.group}>{children}</View>;
}

const useStyles = makeStyles((colors) => ({
  group: {
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md - 4,
    minHeight: 64,
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.md - 2,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    marginTop: -1,
  },
  rowPressed: {
    backgroundColor: colors.surfacePressed,
  },
  tile: {
    width: 46,
    height: 46,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  tileOff: {
    backgroundColor: colors.field,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowName: {
    color: colors.text,
    fontFamily: typography.uiSemiBold,
    fontSize: 15,
  },
  rowDesc: {
    color: colors.textMuted,
    fontFamily: typography.ui,
    fontSize: 13,
  },
  tag: {
    overflow: 'hidden',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    backgroundColor: colors.field,
    color: colors.textMuted,
    fontFamily: typography.mono,
    fontSize: 11,
  },
  tagWarn: {
    backgroundColor: colors.warningSoft,
    color: colors.warning,
  },
}));
