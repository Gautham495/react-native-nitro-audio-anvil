import React from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { colors, radius, spacing } from '../theme';

type Variant = 'record' | 'play' | 'upload' | 'neutral' | 'danger' | 'ghost';

/**
 * Three weights of button:
 * - filled (`record`, `play`, `upload`): the one main action in a group
 * - outlined (`neutral`, `danger`): everything else
 * - text only (`ghost`): the least important action
 */
export function Button({
  title,
  onPress,
  variant = 'neutral',
  disabled = false,
  compact = false,
  style,
}: {
  title: string;
  onPress: () => void;
  variant?: Variant;
  disabled?: boolean;
  compact?: boolean;
  style?: ViewStyle;
}) {
  const tone = TONES[variant];
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }: { pressed: boolean }) => [
        styles.base,
        compact ? styles.compact : styles.regular,
        { backgroundColor: tone.background, borderColor: tone.border },
        pressed && !disabled && styles.pressed,
        disabled && styles.disabled,
        style,
      ]}
    >
      <Text
        style={[
          styles.label,
          compact && styles.labelCompact,
          { color: tone.text },
        ]}
      >
        {title}
      </Text>
    </Pressable>
  );
}

export function ButtonRow({ children }: { children: React.ReactNode }) {
  return <View style={styles.row}>{children}</View>;
}

const TONES: Record<
  Variant,
  { background: string; border: string; text: string }
> = {
  record: {
    background: colors.record,
    border: colors.record,
    text: colors.onAccent,
  },
  play: { background: colors.play, border: colors.play, text: colors.onAccent },
  upload: {
    background: colors.upload,
    border: colors.upload,
    text: colors.onAccent,
  },
  neutral: {
    background: colors.card,
    border: colors.border,
    text: colors.text,
  },
  danger: {
    background: colors.card,
    border: colors.border,
    text: colors.danger,
  },
  ghost: {
    background: 'transparent',
    border: 'transparent',
    text: colors.upload,
  },
};

const styles = StyleSheet.create({
  base: {
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  regular: {
    paddingVertical: 13,
    paddingHorizontal: spacing.lg,
    flexGrow: 1,
    flexBasis: 0,
  },
  compact: { paddingVertical: 7, paddingHorizontal: spacing.md },
  pressed: { opacity: 0.6 },
  disabled: { opacity: 0.35 },
  label: { fontSize: 16, fontWeight: '600' },
  labelCompact: { fontSize: 14 },
  row: { flexDirection: 'row', gap: spacing.sm },
});
