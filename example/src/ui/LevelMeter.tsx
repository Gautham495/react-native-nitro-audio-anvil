import { StyleSheet, View } from 'react-native';

import { colors, radius } from '../theme';

/**
 * Input level as one thin bar, driven by the speaker-window RMS (0…1). Green while the
 * level is comfortable, amber when it is hot, red when it is close to clipping.
 */
export function LevelMeter({ rms, active }: { rms: number; active: boolean }) {
  // Speech RMS on 16-bit PCM usually lands around 0.01–0.15; scale so that range fills the meter.
  const level = active ? Math.min(1, Math.sqrt(rms) * 2.2) : 0;
  const tone =
    level > 0.8 ? colors.record : level > 0.55 ? colors.warn : colors.play;
  return (
    <View
      style={styles.track}
      accessibilityRole="progressbar"
      accessibilityLabel="Input level"
    >
      <View
        style={[styles.fill, { width: `${level * 100}%`, backgroundColor: tone }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.cardRaised,
    overflow: 'hidden',
  },
  fill: { height: '100%', borderRadius: radius.pill },
});
