import { StyleSheet, Text, View } from 'react-native';
import type { RecoveredRecording } from 'react-native-nitro-audio-anvil';

import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { colors, formatClock, spacing } from './theme';

export function RecoveryCard({
  orphans,
  onResume,
  onFinalize,
  onDiscard,
}: {
  orphans: RecoveredRecording[];
  onResume: (orphan: RecoveredRecording) => void;
  onFinalize: (orphan: RecoveredRecording) => void;
  onDiscard: (orphan: RecoveredRecording) => void;
}) {
  if (orphans.length === 0) return null;
  return (
    <Card
      title="Unfinished recordings"
      badge={`${orphans.length} found`}
    >
      <Text style={styles.body}>
        The app closed before these were stopped. Nothing was lost. Keep
        recording into one, finish it as it is, or delete it.
      </Text>
      {orphans.map((orphan, index) => (
        <View
          key={orphan.recordingId}
          style={[styles.item, index > 0 && styles.itemDivider]}
        >
          <Text style={styles.name} selectable>
            {orphan.recordingId}
          </Text>
          <Text style={styles.meta}>
            {formatClock(orphan.totalDurationMs)} recorded in{' '}
            {orphan.segments.length} segment
            {orphan.segments.length === 1 ? '' : 's'}
            {orphan.wasInterrupted ? ', ended by an interruption' : ''}
          </Text>
          <View style={styles.actions}>
            <Button
              title="Keep recording"
              variant="record"
              compact
              onPress={() => onResume(orphan)}
            />
            <Button
              title="Finish"
              variant="neutral"
              compact
              onPress={() => onFinalize(orphan)}
            />
            <Button
              title="Delete"
              variant="danger"
              compact
              onPress={() => onDiscard(orphan)}
            />
          </View>
        </View>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { color: colors.muted, fontSize: 15, lineHeight: 21 },
  item: { gap: spacing.xs, paddingVertical: spacing.md },
  itemDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  name: { color: colors.text, fontSize: 15, fontWeight: '600' },
  meta: {
    color: colors.muted,
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
});
