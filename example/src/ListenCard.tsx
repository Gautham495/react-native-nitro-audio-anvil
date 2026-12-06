import { StyleSheet, Text, View } from 'react-native';

import { Card } from './ui/Card';
import { Button, ButtonRow } from './ui/Button';
import { colors, spacing } from './theme';

// Any HLS player works. The hls.js demo page takes the manifest in its `src` parameter.
const WEB_PLAYER_URL = 'https://hlsjs.video-dev.org/demo/';

export function webPlayerUrl(hlsUrl: string): string {
  return `${WEB_PLAYER_URL}?src=${encodeURIComponent(hlsUrl)}`;
}

type Status = 'waiting' | 'live' | 'paused' | 'ended';

/**
 * The link a listener needs. Shown as soon as streaming starts; the links appear once the
 * first manifest has reached the bucket.
 */
export function ListenCard({
  hlsUrl,
  isStreaming,
  isStopped,
  onCopy,
  onOpen,
  onShare,
}: {
  /** CDN URL of `manifest.m3u8`, or null until the first manifest upload succeeds. */
  hlsUrl: string | null;
  isStreaming: boolean;
  /** The recorder has stopped, so the manifest on the bucket is the final one. */
  isStopped: boolean;
  onCopy: (value: string, label: string) => void;
  onOpen: (url: string) => void;
  onShare: (url: string) => void;
}) {
  if (!isStreaming && !hlsUrl) return null;

  const status: Status = !hlsUrl
    ? 'waiting'
    : isStreaming
      ? 'live'
      : isStopped
        ? 'ended'
        : 'paused';

  const playerUrl = hlsUrl ? webPlayerUrl(hlsUrl) : null;

  return (
    <Card title="Listen" badge={STATUS_NOTE[status]}>
      <Text style={styles.body}>{STATUS_BODY[status]}</Text>

      {hlsUrl && playerUrl ? (
        <>
          <ButtonRow>
            <Button
              title="Open web player"
              variant="upload"
              onPress={() => onOpen(playerUrl)}
            />
            <Button
              title="Copy link"
              variant="neutral"
              onPress={() => onCopy(playerUrl, 'web player link')}
            />
          </ButtonRow>

          <View style={styles.manifest}>
            <View style={styles.manifestText}>
              <Text style={styles.manifestLabel}>
                Stream address for other players
              </Text>
              <Text style={styles.manifestUrl} numberOfLines={2} selectable>
                {hlsUrl}
              </Text>
            </View>
            <Button
              title="Copy"
              variant="ghost"
              compact
              onPress={() => onCopy(hlsUrl, 'stream address')}
            />
          </View>

          <View style={styles.share}>
            <Button
              title="Send the link to someone"
              variant="ghost"
              compact
              onPress={() => onShare(playerUrl)}
            />
          </View>
        </>
      ) : null}
    </Card>
  );
}

const STATUS_NOTE: Record<Status, string> = {
  waiting: 'Getting ready',
  live: 'Live now',
  paused: 'Streaming is off',
  ended: 'Finished',
};

const STATUS_BODY: Record<Status, string> = {
  waiting:
    'The link shows up after the first few seconds of audio reach the bucket.',
  live: 'Anyone with the link hears this recording a few seconds behind you.',
  paused: 'The link plays everything that was sent before streaming stopped.',
  ended: 'The link plays the whole recording from the start.',
};

const styles = StyleSheet.create({
  body: { color: colors.muted, fontSize: 15, lineHeight: 21 },
  manifest: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  manifestText: { flex: 1, gap: 2 },
  manifestLabel: { color: colors.text, fontSize: 14, fontWeight: '600' },
  manifestUrl: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  share: { alignItems: 'flex-start', marginLeft: -spacing.md },
});
