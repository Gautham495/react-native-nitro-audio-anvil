import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Linking,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Share,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';

import {
  Anvil,
  type AnvilListenerSubscription,
  type AnvilRecorder,
  type PCMChunk,
  type RecorderState,
  type RecordingSegment,
  type RecoveredRecording,
  type SpeakerWindow,
} from 'react-native-nitro-audio-anvil';

import { Button, ButtonRow } from './ui/Button';
import { LevelMeter } from './ui/LevelMeter';
import { EventLog } from './EventLog';
import { ListenCard } from './ListenCard';
import { RecordingsList } from './RecordingsList';
import { RecoveryCard } from './RecoveryCard';
import { UploadCard, type UploadTarget } from './UploadCard';
import {
  attachHlsSync,
  drainPendingUploads,
  type HlsSyncEvent,
} from './hlsSyncAgent';
import {
  OUTPUT_DIRECTORY,
  ensureOutputDirectory,
  makeRecordingId,
  recorderService,
} from './recorderService';
import { basename, colors, formatBytes, formatClock, spacing } from './theme';

const CONFIG = {
  segmentDurationMs: 3000,
  fsyncIntervalMs: 500,
  sampleRate: 48000,
  aacBitrate: 96000,
  streamChunkMs: 100,
  speakerWindowMs: 1500,
  speakerWindowHopMs: 750,
  onInterruption: 'resume' as const,
  keepAwakeInBackground: true,
  storageWarningBytes: 100 * 1024 * 1024,
  notification: {
    title: 'Recording',
    text: 'Anvil is capturing audio',
  },
};

export default function App() {
  const [permission, setPermission] = useState<string>('undetermined');
  const [recordingState, setRecordingState] = useState<RecorderState>('idle');
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [durationMs, setDurationMs] = useState(0);
  const [rms, setRms] = useState(0);
  const [segments, setSegments] = useState<RecordingSegment[]>([]);
  const [fullFile, setFullFile] = useState<RecordingSegment | null>(null);
  const [hlsUrl, setHlsUrl] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [uploadTarget, setUploadTarget] = useState<UploadTarget | null>(null);
  const [orphans, setOrphans] = useState<RecoveredRecording[]>([]);
  const [eventLines, setEventLines] = useState<string[]>([]);

  const listenerSubs = useRef<AnvilListenerSubscription[]>([]);
  const detachSync = useRef<(() => void) | null>(null);
  const pcmSequence = useRef(0);

  const log = useCallback((line: string) => {
    setEventLines((prev) =>
      [`${formatClock(Date.now() % 86400000)} ${line}`, ...prev].slice(0, 40)
    );
  }, []);

  const copyToClipboard = useCallback(
    (value: string, label: string) => {
      Clipboard.setString(value);
      log(`copied ${label} to clipboard`);
    },
    [log]
  );

  const teardownRecorder = useCallback(() => {
    detachSync.current?.();
    detachSync.current = null;
    setIsStreaming(false);
    for (const sub of listenerSubs.current) sub.remove();
    listenerSubs.current = [];
  }, []);

  const attachRecorderListeners = useCallback(
    (recorder: AnvilRecorder) => {
      // Recording-side listeners only — no HLS sync here. Streaming is a
      // separate toggle so the user can record locally without pushing to R2.
      for (const sub of listenerSubs.current) sub.remove();
      listenerSubs.current = [
        recorder.addPCMListener((chunk: PCMChunk) => {
          if (chunk.sequenceNumber !== pcmSequence.current) {
            log(
              `pcm gap: expected ${pcmSequence.current} got ${chunk.sequenceNumber}`
            );
            pcmSequence.current = chunk.sequenceNumber;
          }
          pcmSequence.current += 1;
        }),
        recorder.addSpeakerWindowListener((window: SpeakerWindow) => {
          setRms(window.rms);
        }),
        recorder.addSegmentCompletedListener((segment) => {
          setSegments((prev) => [...prev, segment]);
          setDurationMs(recorder.totalDurationMs);
          log(
            `segment ${segment.filename}, ${formatClock(segment.durationMs)}`
          );
        }),
        recorder.addManifestUpdatedListener((path) => {
          log(`manifest ${basename(path)} rewritten`);
        }),
        recorder.addInterruptionListener((event) => {
          log(
            `interruption ${event.phase}, ${event.reason}, resume=${event.shouldResume}`
          );
        }),
        recorder.addRouteChangeListener((event) => {
          log(`route ${event.reason}: ${event.inputName || '?'}`);
        }),
        recorder.addStorageWarningListener((event) => {
          log(`storage warn: ${formatBytes(event.freeBytes)} free`);
        }),
        recorder.addErrorListener((error) => {
          log(`error [${error.code}] ${error.message}`);
        }),
      ];
    },
    [log]
  );

  // Initial load: permission + directory + recovery scan + retry queue.
  useEffect(() => {
    (async () => {
      await ensureOutputDirectory();
      const status = await Anvil.getPermissionStatus();
      setPermission(status);
      log(`init: permission=${status} dir=${OUTPUT_DIRECTORY}`);

      const found = await recorderService.recoverPending();
      setOrphans(found);
      if (found.length > 0) {
        log(`recovery: ${found.length} unsealed folder(s)`);
      }

      await drainPendingUploads((event) => reportSyncEvent(event, log));
    })().catch((error) => log(`init failed: ${String(error)}`));

    return () => {
      teardownRecorder();
    };
  }, [log, teardownRecorder]);

  // Duration + state poll while recording. Owns its own interval.
  useEffect(() => {
    if (recordingState !== 'recording' && recordingState !== 'paused') return;
    const tick = setInterval(() => {
      const recorder = recorderService.active;
      if (!recorder) return;
      setDurationMs(recorder.totalDurationMs);
      setRecordingState(recorder.state);
    }, 500);
    return () => clearInterval(tick);
  }, [recordingState]);

  const requestPermission = useCallback(async () => {
    const status = await Anvil.requestPermission();
    setPermission(status);
    log(`requestPermission: ${status}`);
  }, [log]);

  const startRecording = useCallback(async () => {
    try {
      const id = makeRecordingId();
      setRecordingId(id);
      setSegments([]);
      setFullFile(null);
      setHlsUrl(null);
      setUploadTarget(null);
      pcmSequence.current = 0;
      log(`start recording: ${id}`);

      const recorder = await recorderService.begin({
        recordingId: id,
        config: CONFIG,
      });
      attachRecorderListeners(recorder);
      setRecordingState('recording');
    } catch (error) {
      log(`start failed: ${String(error)}`);
      Alert.alert('Start failed', String(error));
    }
  }, [attachRecorderListeners, log]);

  const stopRecording = useCallback(async () => {
    try {
      log('stop recording');
      const finalSegments = await recorderService.end();
      teardownRecorder();
      setSegments(finalSegments);
      setRecordingState('stopped');
      setDurationMs(finalSegments.reduce((acc, s) => acc + s.durationMs, 0));
      log(`stopped, ${finalSegments.length} segments`);
    } catch (error) {
      log(`stop failed: ${String(error)}`);
    }
  }, [log, teardownRecorder]);

  const pauseOrResume = useCallback(async () => {
    const recorder = recorderService.active;
    if (!recorder) return;
    try {
      if (recorder.state === 'recording') {
        await recorder.pause();
        log('paused');
      } else {
        await recorder.resume();
        log('resumed');
      }
      setRecordingState(recorder.state);
    } catch (error) {
      log(`pause/resume failed: ${String(error)}`);
    }
  }, [log]);

  // Streaming toggle — attaches the HLS sync agent to the active recorder.
  // Can be turned on at any point during a recording; when off, segments are
  // still written to disk but nothing goes to the bucket.
  const startStreaming = useCallback(() => {
    const recorder = recorderService.active;
    if (!recorder) {
      Alert.alert('Not recording', 'Start a recording first.');
      return;
    }
    if (detachSync.current) return;
    log(`start streaming to R2: recording ${recorder.recordingId}`);
    detachSync.current = attachHlsSync(recorder, (event) => {
      reportSyncEvent(event, log);
      if (event.kind === 'manifest' && event.url) {
        setHlsUrl(event.url);
      }
    });
    setIsStreaming(true);
  }, [log]);

  const stopStreaming = useCallback(() => {
    if (!detachSync.current) return;
    log('stop streaming to R2');
    detachSync.current();
    detachSync.current = null;
    setIsStreaming(false);
  }, [log]);

  const concatenate = useCallback(async () => {
    if (!recordingId) return;
    try {
      const outputPath = `${OUTPUT_DIRECTORY}/${recordingId}.aac`;
      log(`concatenating: ${basename(outputPath)}`);
      const result = await recorderService.concatenate(recordingId, outputPath);
      setFullFile(result);
      setUploadTarget({
        path: result.filePath,
        sizeBytes: result.fileSize,
        durationMs: result.durationMs,
      });
      log(
        `concatenated: ${formatBytes(result.fileSize)}, ${formatClock(result.durationMs)}`
      );
    } catch (error) {
      log(`concatenate failed: ${String(error)}`);
    }
  }, [recordingId, log]);

  const discardCurrent = useCallback(async () => {
    if (!recordingId) return;
    try {
      const removed = await recorderService.deleteRecording(recordingId);
      log(`delete ${recordingId}: ${removed}`);
      setRecordingId(null);
      setSegments([]);
      setFullFile(null);
      setHlsUrl(null);
      setUploadTarget(null);
      setRecordingState('idle');
    } catch (error) {
      log(`delete failed: ${String(error)}`);
    }
  }, [recordingId, log]);

  // Recovery flow: three verbs, all self-contained.
  const resumeOrphan = useCallback(
    async (orphan: RecoveredRecording) => {
      try {
        log(`resume orphan: ${orphan.recordingId}`);
        pcmSequence.current = 0;
        const recorder = await recorderService.begin({
          recordingId: orphan.recordingId,
          config: { ...CONFIG, resume: true },
        });
        attachRecorderListeners(recorder);
        setRecordingId(orphan.recordingId);
        setSegments(orphan.segments);
        setDurationMs(orphan.totalDurationMs);
        setFullFile(null);
        setHlsUrl(null);
        setUploadTarget(null);
        setOrphans((prev) =>
          prev.filter((o) => o.recordingId !== orphan.recordingId)
        );
        setRecordingState('recording');
      } catch (error) {
        log(`resume failed: ${String(error)}`);
        Alert.alert('Resume failed', String(error));
      }
    },
    [attachRecorderListeners, log]
  );

  const finalizeOrphan = useCallback(
    async (orphan: RecoveredRecording) => {
      try {
        const outputPath = `${OUTPUT_DIRECTORY}/${orphan.recordingId}.aac`;
        log(`finalize orphan: ${basename(outputPath)}`);
        const result = await recorderService.concatenate(
          orphan.recordingId,
          outputPath
        );
        setRecordingId(orphan.recordingId);
        setSegments(orphan.segments);
        setFullFile(result);
        setUploadTarget({
          path: result.filePath,
          sizeBytes: result.fileSize,
          durationMs: result.durationMs,
        });
        setDurationMs(result.durationMs);
        setRecordingState('stopped');
        setOrphans((prev) =>
          prev.filter((o) => o.recordingId !== orphan.recordingId)
        );
        log(
          `finalized: ${formatBytes(result.fileSize)}, ${formatClock(result.durationMs)}`
        );
      } catch (error) {
        log(`finalize failed: ${String(error)}`);
        Alert.alert('Finalize failed', String(error));
      }
    },
    [log]
  );

  const discardOrphan = useCallback(
    async (orphan: RecoveredRecording) => {
      try {
        const removed = await recorderService.deleteRecording(
          orphan.recordingId
        );
        log(`discard orphan ${orphan.recordingId}: ${removed}`);
        setOrphans((prev) =>
          prev.filter((o) => o.recordingId !== orphan.recordingId)
        );
      } catch (error) {
        log(`discard orphan failed: ${String(error)}`);
      }
    },
    [log]
  );

  const openUrl = useCallback(
    async (url: string) => {
      try {
        await Linking.openURL(url);
      } catch (error) {
        log(`open failed: ${String(error)}`);
      }
    },
    [log]
  );

  const shareUrl = useCallback(
    async (url: string) => {
      try {
        await Share.share({ message: url });
      } catch (error) {
        log(`share failed: ${String(error)}`);
      }
    },
    [log]
  );

  const shareFile = useCallback(
    async (segment: RecordingSegment) => {
      try {
        const uri = segment.filePath.startsWith('file://')
          ? segment.filePath
          : `file://${segment.filePath}`;
        await Share.share({ url: uri, message: segment.filename });
      } catch (error) {
        log(`share failed: ${String(error)}`);
      }
    },
    [log]
  );

  const canStream =
    recordingState === 'recording' || recordingState === 'paused';
  const isRecording = recordingState === 'recording';
  const segmentCount = `${segments.length} segment${
    segments.length === 1 ? '' : 's'
  }`;

  const statusText =
    recordingState === 'recording'
      ? isStreaming
        ? 'Recording and streaming live'
        : 'Recording'
      : recordingState === 'paused'
        ? 'Paused'
        : recordingState === 'stopped'
          ? 'Stopped'
          : recordingState === 'idle'
            ? 'Ready'
            : recordingState;

  const statusColor =
    recordingState === 'recording'
      ? colors.record
      : recordingState === 'paused'
        ? colors.warn
        : colors.faint;

  const transportTitle = canStream
    ? 'Stop recording'
    : recordingState === 'stopped'
      ? 'Record again'
      : 'Start recording';

  const transportHint =
    recordingState === 'recording'
      ? `${segmentCount} saved on this phone so far`
      : recordingState === 'paused'
        ? 'Nothing is being captured while paused'
        : recordingState === 'stopped'
          ? `${segmentCount}, ${formatClock(durationMs)} in total`
          : 'Audio is written to disk twice a second as you talk';

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="dark-content" backgroundColor={colors.background} />
      <ScrollView style={styles.page} contentContainerStyle={styles.scroll}>
        {/* The recorder itself: status, clock, input level, transport. */}
        <View style={styles.deck}>
          <Text style={styles.appName}>Anvil recorder</Text>

          <View style={styles.statusRow}>
            <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
            <Text style={styles.statusText}>{statusText}</Text>
          </View>

          <Text style={[styles.clock, !isRecording && styles.clockIdle]}>
            {formatClock(durationMs)}
          </Text>

          <LevelMeter rms={rms} active={isRecording} />

          {permission !== 'granted' ? (
            <View style={styles.permission}>
              <Text style={styles.transportHint}>
                Anvil needs the microphone before it can record.
              </Text>
              <ButtonRow>
                <Button
                  title="Allow microphone"
                  variant="record"
                  onPress={requestPermission}
                />
              </ButtonRow>
            </View>
          ) : (
            <View style={styles.transport}>
              <Pressable
                onPress={canStream ? stopRecording : startRecording}
                accessibilityRole="button"
                accessibilityLabel={transportTitle}
                style={({ pressed }: { pressed: boolean }) => [
                  styles.transportButton,
                  pressed && styles.transportPressed,
                ]}
              >
                <View
                  style={canStream ? styles.stopGlyph : styles.recordGlyph}
                />
              </Pressable>
              <View style={styles.transportText}>
                <Text style={styles.transportTitle}>{transportTitle}</Text>
                <Text style={styles.transportHint}>{transportHint}</Text>
              </View>
              {canStream ? (
                <Button
                  title={isRecording ? 'Pause' : 'Resume'}
                  variant="neutral"
                  compact
                  onPress={pauseOrResume}
                />
              ) : null}
            </View>
          )}
        </View>

        <View style={styles.body}>
          <View style={styles.setting}>
            <View style={styles.settingText}>
              <Text style={styles.settingTitle}>Stream while recording</Text>
              <Text style={styles.settingHint}>
                {canStream
                  ? 'Each segment uploads to R2 as soon as it is written, so people can listen live.'
                  : 'Start a recording to turn this on.'}
              </Text>
            </View>
            <Switch
              value={isStreaming}
              onValueChange={(on: boolean) =>
                on ? startStreaming() : stopStreaming()
              }
              disabled={!canStream}
              trackColor={{ true: colors.upload, false: colors.cardRaised }}
            />
          </View>

          {recordingId ? (
            <View style={[styles.setting, styles.settingDivider]}>
              <View style={styles.settingText}>
                <Text style={styles.settingTitle}>Recording name</Text>
                <Text style={styles.settingHint} selectable>
                  {recordingId}
                </Text>
              </View>
              <Button
                title="Copy"
                variant="ghost"
                compact
                onPress={() =>
                  copyToClipboard(recordingId, `recording name ${recordingId}`)
                }
              />
            </View>
          ) : null}

          {recordingState === 'stopped' && recordingId ? (
            <View style={styles.afterStop}>
              <ButtonRow>
                <Button
                  title="Join into one file"
                  variant="neutral"
                  onPress={concatenate}
                />
                <Button
                  title="Delete recording"
                  variant="danger"
                  onPress={discardCurrent}
                />
              </ButtonRow>
            </View>
          ) : null}

          <RecoveryCard
            orphans={orphans}
            onResume={resumeOrphan}
            onFinalize={finalizeOrphan}
            onDiscard={discardOrphan}
          />

          <ListenCard
            hlsUrl={hlsUrl}
            isStreaming={isStreaming}
            isStopped={recordingState === 'stopped'}
            onCopy={copyToClipboard}
            onOpen={openUrl}
            onShare={shareUrl}
          />

          <RecordingsList
            fullFile={fullFile}
            segments={segments}
            onShare={shareFile}
            onUploadTarget={(segment) =>
              setUploadTarget({
                path: segment.filePath,
                sizeBytes: segment.fileSize,
                durationMs: segment.durationMs,
              })
            }
          />

          <UploadCard
            target={uploadTarget}
            onUploaded={(url) => {
              log(`whole recording uploaded: ${url}`);
              copyToClipboard(url, 'recording link');
            }}
            log={log}
          />

          <EventLog lines={eventLines} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function reportSyncEvent(event: HlsSyncEvent, log: (line: string) => void) {
  if (event.error) {
    log(`sync ${event.kind} ${event.filename} failed: ${event.error}`);
  } else {
    log(`sync ${event.kind} ${event.filename}: ${event.url ?? 'ok'}`);
  }
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  page: { backgroundColor: colors.card },
  scroll: { paddingBottom: Platform.select({ ios: 40, default: 24 }) },

  // Recorder deck
  deck: {
    backgroundColor: colors.background,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  appName: { color: colors.muted, fontSize: 15, fontWeight: '600' },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  statusDot: { width: 10, height: 10, borderRadius: 5 },
  statusText: { color: colors.text, fontSize: 17, fontWeight: '600' },
  clock: {
    color: colors.text,
    fontSize: 76,
    lineHeight: 82,
    fontWeight: '300',
    letterSpacing: -2,
    fontVariant: ['tabular-nums'],
    marginLeft: -3,
  },
  clockIdle: { color: colors.faint },

  // Transport
  transport: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.md,
  },
  transportButton: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  transportPressed: { backgroundColor: colors.cardRaised },
  recordGlyph: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.record,
  },
  stopGlyph: {
    width: 24,
    height: 24,
    borderRadius: 5,
    backgroundColor: colors.text,
  },
  transportText: { flex: 1, gap: 2 },
  transportTitle: { color: colors.text, fontSize: 17, fontWeight: '600' },
  transportHint: { color: colors.muted, fontSize: 14, lineHeight: 19 },
  permission: { gap: spacing.md, marginTop: spacing.md },

  // Page body
  body: { backgroundColor: colors.card, paddingHorizontal: spacing.lg },
  setting: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.lg,
  },
  settingDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  settingText: { flex: 1, gap: 2 },
  settingTitle: { color: colors.text, fontSize: 16, fontWeight: '600' },
  settingHint: { color: colors.muted, fontSize: 14, lineHeight: 19 },
  afterStop: { paddingBottom: spacing.lg },
});
