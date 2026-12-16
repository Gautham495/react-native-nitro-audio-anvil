import AVFoundation
import Foundation

/// Configures AVAudioSession for recording and forwards session notifications to closures
/// that are always invoked on the owner queue.
///
/// Category `.playAndRecord`, mode `.default`.
///
/// Interruptions, by OS version:
///  - iOS 27+ (built with Xcode 27 / Swift 6.4+): the lifecycle notifications Apple now
///    recommends, `didBecomeInactiveNotification` (BEGAN, when the system deactivated us)
///    and `resumptionRecommendationNotification` (ENDED). Apple: these "don't get out of
///    sync when the system can't deliver an end event".
///  - iOS 26 and earlier, or an older Xcode: the legacy `interruptionNotification`, which
///    Apple deprecates from iOS 27.
/// Only one of the two sets is observed, so an interruption is never reported twice.
final class AnvilAudioSession {
  private let queue: DispatchQueue
  private let callObserver = AnvilCallObserver()
  private var observers: [NSObjectProtocol] = []
  private var lastInputUID = ""

  var onInterruptionBegan: ((AnvilInterruptionReason) -> Void)?
  var onInterruptionEnded: ((Bool) -> Void)?
  var onRouteChanged: ((RouteChangeReason, String, Bool) -> Void)?
  var onMediaServicesReset: (() -> Void)?

  init(queue: DispatchQueue) {
    self.queue = queue
  }

  func activate(preferredSampleRate: Double) throws {
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(.playAndRecord, mode: .default, options: Self.categoryOptions)
      try session.setPreferredSampleRate(preferredSampleRate)
      try session.setActive(true, options: [])
    } catch {
      throw AnvilError(.session, "AVAudioSession activation failed: \(error.localizedDescription)")
    }
    lastInputUID = session.anvilCurrentInputUID
    if observers.isEmpty {
      startObserving()
    }
  }

  func deactivate() {
    stopObserving()
    try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
  }

  /// Bluetooth input options.
  ///  - iOS 26+: `.allowBluetoothHFP` (the new name for `.allowBluetooth`; Apple: the behaviour
  ///    is exactly the same) plus `.bluetoothHighQualityRecording`, which records from
  ///    supported AirPods at full bandwidth instead of the hands-free profile. Apple
  ///    documents HFP as the fallback when the route doesn't support it, and the option
  ///    only applies in `.default` mode, which is what Anvil uses.
  ///  - Older: `.allowBluetooth`.
  private static var categoryOptions: AVAudioSession.CategoryOptions {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      return [.allowBluetoothHFP, .bluetoothHighQualityRecording, .allowBluetoothA2DP, .defaultToSpeaker]
    }
    #endif
    return [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker]
  }

  private func startObserving() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    #if compiler(>=6.4)
    if #available(iOS 27.0, *) {
      observers.append(center.addObserver(forName: AVAudioSession.didBecomeInactiveNotification, object: session, queue: nil) { [weak self] notification in
        self?.handleDeactivation(notification)
      })
      observers.append(center.addObserver(forName: AVAudioSession.resumptionRecommendationNotification, object: session, queue: nil) { [weak self] notification in
        self?.handleResumptionRecommendation(notification)
      })
    } else {
      observeLegacyInterruptions(center, session)
    }
    #else
    observeLegacyInterruptions(center, session)
    #endif
    observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: nil) { [weak self] notification in
      self?.handleRouteChange(notification)
    })
    observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) { [weak self] _ in
      self?.queue.async { self?.onMediaServicesReset?() }
    })
  }

  private func observeLegacyInterruptions(_ center: NotificationCenter, _ session: AVAudioSession) {
    observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] notification in
      self?.handleInterruption(notification)
    })
  }

  #if compiler(>=6.4)
  /// iOS 27 BEGAN: the session went inactive. Our own `setActive(false)` (source `.app`)
  /// is ignored; only a system deactivation is an interruption.
  @available(iOS 27.0, *)
  private func handleDeactivation(_ notification: Notification) {
    guard let context = notification.userInfo?[AVAudioSession.deactivationContextKey]
            as? AVAudioSession.DeactivationContext else { return }
    switch context.source {
    case .app:
      return
    case .system:
      var reason = AnvilInterruptionReason.other
      if callObserver.hasActiveCall {
        reason = .call
      } else {
        let described: Any? = context.interruptionContext?.reason
        if let legacy = described as? AVAudioSession.InterruptionReason {
          reason = AnvilInterruptionReason.from(legacy)
        }
      }
      queue.async { [weak self] in self?.onInterruptionBegan?(reason) }
    @unknown default:
      return
    }
  }

  /// iOS 27 ENDED: the system's recommendation on whether to resume. Also posted in some
  /// cases where an activation was rejected; the recorder ignores it unless interrupted.
  @available(iOS 27.0, *)
  private func handleResumptionRecommendation(_ notification: Notification) {
    guard let context = notification.userInfo?[AVAudioSession.resumptionContextKey]
            as? AVAudioSession.ResumptionContext else { return }
    let shouldResume: Bool
    switch context.recommendation {
    case .shouldResume:
      shouldResume = true
    case .shouldNotResume:
      shouldResume = false
    @unknown default:
      shouldResume = false
    }
    queue.async { [weak self] in self?.onInterruptionEnded?(shouldResume) }
  }
  #endif

  private func stopObserving() {
    for observer in observers {
      NotificationCenter.default.removeObserver(observer)
    }
    observers.removeAll()
  }

  private func handleInterruption(_ notification: Notification) {
    guard let type = notification.anvilInterruptionType else { return }
    switch type {
    case .began:
      let reason = callObserver.hasActiveCall ? AnvilInterruptionReason.call : notification.anvilInterruptionReason
      queue.async { [weak self] in self?.onInterruptionBegan?(reason) }
    case .ended:
      let shouldResume = notification.anvilShouldResume
      queue.async { [weak self] in self?.onInterruptionEnded?(shouldResume) }
    @unknown default:
      break
    }
  }

  private func handleRouteChange(_ notification: Notification) {
    let reason = RouteChangeReason.from(notification.anvilRouteChangeReason)
    let session = AVAudioSession.sharedInstance()
    let uid = session.anvilCurrentInputUID
    let name = session.anvilCurrentInputName
    queue.async { [weak self] in
      guard let self = self else { return }
      let changed = uid != self.lastInputUID
      self.lastInputUID = uid
      self.onRouteChanged?(reason, name, changed)
    }
  }
}
