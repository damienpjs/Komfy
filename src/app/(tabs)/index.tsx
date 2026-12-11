/**
 * Create (home tab): four engine cards, Krea 2, FIBO 2.0, LTX 2.5 and Audio
 * (src/workflows/catalog ENGINES). A card with several entries opens its
 * engine screen (src/app/engine/[key]); a card with a single entry opens
 * that workflow directly, on its family's last-used mode.
 *
 * A card whose workflows miss requirements on the server (custom nodes,
 * model files, cf. useAvailability) says so and stays tappable: POST
 * /prompt remains the final judge. While availability is unknown (loading,
 * server unreachable) nothing is flagged.
 */

import { useRouter, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { WorkflowIcon } from '../../components/WorkflowIcon';
import { useAvailability } from '../../hooks/useAvailability';
import { useCatalogPrefs } from '../../store/catalogPrefs';
import { radii, spacing, typography } from '../../theme/tokens';
import { makeStyles, useTheme } from '../../theme/theme';
import {
  ENGINES,
  engineEntries,
  engineManifestIds,
  entryTarget,
  type EngineCard,
} from '../../workflows/catalog';
import { engineAvailability } from '../../workflows/requirements';

/** Model tags of a card's entries, as shown on their rows (KREA 2…). */
function engineTag(engine: EngineCard): string {
  return [...new Set(engineEntries(engine).map((e) => e.engine))].join(' · ');
}

export default function CreateScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const router = useRouter();
  const { t } = useTranslation();
  const availability = useAvailability();
  const lastMember = useCatalogPrefs((s) => s.lastMember);

  const open = (engine: EngineCard) => {
    const entries = engineEntries(engine);
    if (entries.length === 1) {
      router.push(`/workflow/${entryTarget(entries[0], lastMember)}` as Href);
    } else {
      router.push(`/engine/${engine.key}` as Href);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {ENGINES.map((engine) => {
        const check = engineAvailability(engineManifestIds(engine), availability);
        const allMissing = check != null && check.total > 0 && check.unavailable === check.total;
        const someMissing = check != null && check.unavailable > 0 && !allMissing;
        const warning = allMissing
          ? t('catalog.engineMissingAll', { item: check.firstMissing })
          : someMissing
            ? t('catalog.engineMissingSome', { count: check.unavailable, total: check.total })
            : undefined;
        return (
          <Pressable
            key={engine.key}
            accessibilityRole="button"
            accessibilityHint={warning}
            onPress={() => open(engine)}
            style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
          >
            <View style={[styles.tile, allMissing && styles.tileOff]}>
              <WorkflowIcon
                name={engine.icon}
                size={34}
                color={allMissing ? colors.textDisabled : colors.accent}
                knockout={allMissing ? colors.field : colors.accentSoft}
              />
            </View>
            <View style={styles.cardText}>
              <View style={styles.cardHead}>
                <Text style={styles.cardName} numberOfLines={1}>
                  {t(engine.name)}
                </Text>
                <Text style={styles.tag}>{engineTag(engine)}</Text>
              </View>
              <Text style={styles.cardDesc} numberOfLines={2}>
                {t(engine.description)}
              </Text>
              {warning != null && (
                <Text style={styles.cardWarning} numberOfLines={2}>
                  {warning}
                </Text>
              )}
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const useStyles = makeStyles((colors) => ({
  container: {
    flex: 1,
  },
  content: {
    padding: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.md - 4,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 96,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardPressed: {
    backgroundColor: colors.surfacePressed,
  },
  tile: {
    width: 60,
    height: 60,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  tileOff: {
    backgroundColor: colors.field,
  },
  cardText: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  // The model tags go under the name when they no longer fit beside it
  // (the Audio card lists four engines): the name never shrinks.
  cardHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.sm,
    rowGap: 4,
  },
  cardName: {
    flexShrink: 0,
    maxWidth: '100%',
    color: colors.text,
    fontFamily: typography.uiSemiBold,
    fontSize: typography.sizes.lg,
  },
  cardDesc: {
    color: colors.textMuted,
    fontFamily: typography.ui,
    fontSize: typography.sizes.sm,
  },
  cardWarning: {
    color: colors.warning,
    fontFamily: typography.uiMedium,
    fontSize: 13,
  },
  tag: {
    maxWidth: '100%',
    overflow: 'hidden',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    backgroundColor: colors.field,
    color: colors.textMuted,
    fontFamily: typography.mono,
    fontSize: 11,
  },
}));
