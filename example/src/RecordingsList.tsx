import { StyleSheet, Text, View } from 'react-native';
import type { RecordingSegment } from 'react-native-nitro-audio-anvil';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { basename, colors, formatBytes, formatClock, spacing } from './theme';

export function RecordingsList({
  fullFile,
  segments,
  onShare,
  onUploadTarget,
}: {
  fullFile: RecordingSegment | null;
  segments: RecordingSegment[];
  onShare: (fullFile: RecordingSegment) => void;
  onUploadTarget: (segment: RecordingSegment) => void;
}) {
  if (!fullFile && segments.length === 0) return null;
  return (
    <Card
      title="Files on this phone"
      badge={`${segments.length} segment${segments.length === 1 ? '' : 's'}`}
    >
      {fullFile ? (
        <View style={styles.full}>
          <View style={styles.rowText}>
            <Text style={styles.name}>{basename(fullFile.filePath)}</Text>
            <Text style={styles.meta}>
              The whole recording as one file, {formatClock(fullFile.durationMs)}{' '}
              long, {formatBytes(fullFile.fileSize)}
            </Text>
          </View>
          <View style={styles.fullActions}>
            <Button
              title="Upload"
              variant="upload"
              compact
              onPress={() => onUploadTarget(fullFile)}
            />
            <Button
              title="Share"
              variant="neutral"
              compact
              onPress={() => onShare(fullFile)}
            />
          </View>
        </View>
      ) : null}

      <View>
        {segments.map((segment, index) => (
          <View
            key={segment.filePath}
            style={[styles.row, index > 0 && styles.rowDivider]}
          >
            <View style={styles.rowText}>
              <Text style={styles.name}>{segment.filename}</Text>
              <Text style={styles.meta}>
                {formatClock(segment.durationMs)} long, starts at{' '}
                {formatClock(segment.mediaStartMs)}
              </Text>
              {segment.wasInterrupted ? (
                <Text style={styles.flag}>
                  Cut short by {segment.interruptionReason ?? 'an interruption'}
                </Text>
              ) : null}
              {segment.routeChanged ? (
                <Text style={styles.flag}>The input device changed here</Text>
              ) : null}
            </View>
            <View style={styles.rowEnd}>
              <Text style={styles.size}>{formatBytes(segment.fileSize)}</Text>
              <Text style={styles.hash}>{segment.sha256.slice(0, 8)}</Text>
            </View>
          </View>
        ))}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  full: {
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: 10,
    backgroundColor: colors.background,
  },
  fullActions: { flexDirection: 'row', gap: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  rowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  rowText: { flex: 1, gap: 2 },
  rowEnd: { alignItems: 'flex-end', gap: 2 },
  name: { color: colors.text, fontSize: 15, fontWeight: '600' },
  meta: {
    color: colors.muted,
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  flag: { color: colors.warn, fontSize: 13, lineHeight: 18 },
  size: { color: colors.text, fontSize: 14, fontVariant: ['tabular-nums'] },
  hash: { color: colors.faint, fontSize: 12, fontVariant: ['tabular-nums'] },
});
