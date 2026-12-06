import Foundation

/// Data-protection class for everything Anvil writes.
///
/// Segments, the manifest and sentinels are produced while the phone is in a pocket, so
/// they are routinely **closed while the device is locked** and then opened again by a
/// different reader (your JS upload path, a background `URLSession`, `retryPendingUploads`
/// on the next launch). Under `NSFileProtectionComplete` or `CompleteUnlessOpen` — the
/// classes an app gets by enabling the Data Protection capability, or by inheriting them
/// from the folder it chose as `outputDirectory` — a closed file cannot be opened until the
/// user unlocks the phone. Recording itself keeps working (`CompleteUnlessOpen` allows
/// creating new files while locked), which is exactly why the failure shows up one layer
/// later as "the upload only works in the foreground".
///
/// `completeUntilFirstUserAuthentication` keeps the data encrypted at rest until the first
/// unlock after boot, and readable from then on, locked or not. That is the class Apple
/// recommends for files that must be transferred in the background.
enum AnvilFileProtection {
  static let attributes: [FileAttributeKey: Any] = [
    .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
  ]

  /// Best effort: an attribute error is never a reason to lose audio.
  static func apply(to url: URL) {
    try? FileManager.default.setAttributes(attributes, ofItemAtPath: url.path)
  }

  /// `FileManager.createFile` with the protection class baked in.
  @discardableResult
  static func createFile(at url: URL) -> Bool {
    return FileManager.default.createFile(atPath: url.path, contents: nil, attributes: attributes)
  }
}
