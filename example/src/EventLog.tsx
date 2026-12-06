import { StyleSheet, Text } from 'react-native';
import { Card } from './ui/Card';
import { colors } from './theme';

export function EventLog({ lines }: { lines: string[] }) {
  return (
    <Card
      title="Activity"
      badge={lines.length > 0 ? `last ${lines.length}` : undefined}
    >
      {lines.length === 0 ? (
        <Text style={styles.empty}>
          Nothing yet. Recorder and upload events show up here as they happen.
        </Text>
      ) : null}
      {lines.map((line, index) => (
        <Text key={index} style={[styles.line, index === 0 && styles.latest]}>
          {line}
        </Text>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  empty: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  line: {
    color: colors.muted,
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  latest: { color: colors.text },
});
