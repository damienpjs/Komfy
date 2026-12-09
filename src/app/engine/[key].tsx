/**
 * Engine screen: the workflows of one Create card (Krea 2, LTX 2.5…), in
 * sections, one row per catalogue entry. A family (Repaint a zone, Video)
 * opens on its last-used mode, as the Create screen did before the cards.
 */

import { Stack, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ScrollView, Text, View } from 'react-native';
import { CatalogGroup, CatalogRow } from '../../components/CatalogRow';
import { useAvailability } from '../../hooks/useAvailability';
import { useCatalogPrefs } from '../../store/catalogPrefs';
import { spacing, typography } from '../../theme/tokens';
import { makeStyles } from '../../theme/theme';
import { ENGINES, entryTarget } from '../../workflows/catalog';

export default function EngineScreen() {
  const styles = useStyles();
  const router = useRouter();
  const { t } = useTranslation();
  const { key } = useLocalSearchParams<{ key: string }>();
  const availability = useAvailability();
  const lastMember = useCatalogPrefs((s) => s.lastMember);
  const engine = ENGINES.find((e) => e.key === key);

  if (!engine) {
    return (
      <View style={styles.center}>
        <Text style={styles.errorText}>{t('launch.notFound')}</Text>
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: t(engine.name) }} />
      {engine.sections.map((section, index) => (
        <View key={section.key}>
          <Text style={[styles.sectionTitle, index === 0 && styles.sectionFirst]}>
            {t(section.title)}
          </Text>
          <CatalogGroup>
            {section.entries.map((entry) => {
              const manifestId = entryTarget(entry, lastMember);
              return (
                <CatalogRow
                  key={entry.key}
                  icon={entry.icon}
                  name={t(entry.name)}
                  description={t(entry.description)}
                  engine={entry.engine}
                  check={availability?.[manifestId]}
                  onPress={() => router.push(`/workflow/${manifestId}` as Href)}
                />
              );
            })}
          </CatalogGroup>
        </View>
      ))}
    </ScrollView>
  );
}

const useStyles = makeStyles((colors) => ({
  container: {
    flex: 1,
  },
  content: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.sm,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorText: {
    color: colors.danger,
    fontFamily: typography.uiSemiBold,
    fontSize: typography.sizes.md,
  },
  sectionTitle: {
    marginTop: spacing.lg - 2,
    marginBottom: spacing.sm,
    color: colors.textMuted,
    fontFamily: typography.mono,
    fontSize: typography.sizes.xs,
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  sectionFirst: {
    marginTop: spacing.md,
  },
}));
