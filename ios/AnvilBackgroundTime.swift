import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// Runs a short piece of work under a `UIApplication` background-task assertion.
///
/// While the microphone is capturing, the `audio` background mode keeps the app running.
/// The moment capture stops (pause, interruption, media-services reset, failure) that
/// reason is gone, and iOS may suspend a backgrounded app before the last segment is
/// drained, fsync'd and added to the manifest. Wrapping that finalize step in an
/// assertion gives it the few hundred milliseconds it needs.
///
/// Safe to call from any queue. Does nothing in app extensions.
enum AnvilBackgroundTime {
  static func run(_ name: String, _ work: () throws -> Void) rethrows {
    #if canImport(UIKit)
    let token = Token(name: name)
    defer { token.end() }
    #endif
    try work()
  }

  #if canImport(UIKit)
  private final class Token {
    private let lock = NSLock()
    private var identifier: UIBackgroundTaskIdentifier = .invalid

    init(name: String) {
      guard let application = AnvilBackgroundTime.application else { return }
      // Held across begin so an expiration handler that fires straight away (on the main
      // thread) waits for the identifier to be stored, and then ends it.
      lock.lock()
      identifier = application.beginBackgroundTask(withName: name) { [weak self] in
        // Out of time: release this assertion (not some later one).
        self?.end()
      }
      lock.unlock()
    }

    func end() {
      lock.lock()
      let id = identifier
      identifier = .invalid
      lock.unlock()
      guard id != .invalid, let application = AnvilBackgroundTime.application else { return }
      application.endBackgroundTask(id)
    }
  }

  /// `UIApplication.shared` does not exist in app extensions; resolve it dynamically so
  /// the pod still links there.
  private static let application: UIApplication? = {
    guard !Bundle.main.bundlePath.hasSuffix(".appex") else { return nil }
    let selector = NSSelectorFromString("sharedApplication")
    guard UIApplication.responds(to: selector) else { return nil }
    return UIApplication.perform(selector)?.takeUnretainedValue() as? UIApplication
  }()
  #endif
}
