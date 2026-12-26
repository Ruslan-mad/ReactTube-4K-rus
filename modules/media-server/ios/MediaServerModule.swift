// Expo bridge for the loopback HLS server and JavaScript-backed SABR segments.
// Segment bytes are copied synchronously while the JavaScript buffer is valid.

import CoreMedia
import Foundation
import ExpoModulesCore
import VideoToolbox

public class MediaServerModule: Module {
  private let server = LocalMediaServer()

  private typealias PendingSegment = (path: String, completion: (Result<MediaServerResponse, MediaServerError>) -> Void)
  private var pending: [Int: PendingSegment] = [:]
  private var registeredPrefixes = Set<String>()
  private var nextRequestId = 1
  private let lock = NSLock()

  public func definition() -> ModuleDefinition {
    Name("MediaServer")

    Events("onSegmentRequest")

    OnDestroy {
      // A JavaScript reload must not leave a listener without a segment provider.
      self.server.stop()
      self.clearPending()
    }

    AsyncFunction("startServer") { () -> [String: Any] in
      let port = try self.server.start()
      return [ "port": Int(port) ]
    }

    AsyncFunction("stopServer") { () in
      self.server.stop()
      self.clearPending()
    }

    Function("supportsAv1") { () -> Bool in
      VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1)
    }

    Function("prepareVp9Decoder") { () -> Bool in
      #if os(tvOS)
      guard #available(tvOS 26.2, *) else { return false }
      VTRegisterSupplementalVideoDecoderIfAvailable(kCMVideoCodecType_VP9)
      return VTIsHardwareDecodeSupported(kCMVideoCodecType_VP9)
      #else
      return false
      #endif
    }

    Function("writePlaybackDiagnostic") { (json: String) -> Bool in
      guard json.utf8.count <= 4_096,
            let input = json.data(using: .utf8),
            let object = try? JSONSerialization.jsonObject(with: input) as? [String: Any],
            let code = object["code"] as? String,
            [
              "quality_evaluated", "source_resolution_started", "source_resolution_failed",
              "source_resolution_ready", "tv_metadata_ready", "player_source_ready",
              "signed_in_fallback_started", "signed_in_fallback_ready", "signed_in_fallback_failed",
              "avc1080_fallback_ready", "decoder_ready", "decoder_unavailable",
              "hls_http_error", "hls_invalid_manifest", "vp9_variant_not_found",
              "vp9_variant_selected", "vp9_playback_size", "vp9_start_failed", "avc_fallback_selected"
            ].contains(code),
            let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
      else { return false }

      let allowedKeys: Set<String> = [
        "code", "requestedTier", "selectedTier", "width", "height", "codec",
        "variantCount", "httpStatus", "hasHls", "canGenerateHls", "tvGateEnabled",
        "decoderAvailable", "failureClass", "attemptCodes", "signedInAttemptCodes", "updatedAt",
        "client", "signedIn", "adaptiveFormats", "videoRange", "hdr", "prepMs"
      ]
      guard object.keys.allSatisfy({ allowedKeys.contains($0) }) else { return false }
      if let prepValue = object["prepMs"] {
        guard let prepNumber = prepValue as? NSNumber,
              CFGetTypeID(prepNumber) != CFBooleanGetTypeID(),
              let prepMs = Int(exactly: prepNumber.doubleValue),
              prepMs >= 0
        else { return false }
      }
      if let codec = object["codec"] as? String, codec.utf8.count > 64 { return false }
      let attemptCodes: Set<String> = ["LOGIN_REQUIRED", "UNPLAYABLE", "ERROR", "OK", "other"]
      for key in ["attemptCodes", "signedInAttemptCodes"] {
        if let values = object[key] as? [String],
           values.count > 16 || !values.allSatisfy({ attemptCodes.contains($0) }) {
          return false
        }
      }
      if let failureClass = object["failureClass"] as? String,
         !["login_required", "network", "other"].contains(failureClass) {
        return false
      }
      if let videoRange = object["videoRange"] as? String,
         !["PQ", "HLG", "SDR", "unknown"].contains(videoRange) {
        return false
      }
      if object["hdr"] != nil, object["hdr"] as? Bool == nil {
        return false
      }
      if let client = object["client"] as? String,
         !["TV", "TV_SIMPLY", "TV_DOWNGRADED", "VISIONOS", "IOS", "ANDROID_VR", "WEB", "MWEB", "other"].contains(client) {
        return false
      }
      let formatKeys: Set<String> = [
        "itag", "codec", "width", "height", "fps", "container", "hasUrl",
        "hasCipher", "hasIndexRange", "hasInitRange", "colorPrimaries",
        "colorTransfer", "colorMatrix", "hdr"
      ]
      if let formats = object["adaptiveFormats"] as? [[String: Any]] {
        guard formats.count <= 8 else { return false }
        for format in formats {
          guard format.keys.allSatisfy({ formatKeys.contains($0) }),
                format["itag"] as? Int != nil,
                ["mp4", "webm", "other"].contains(format["container"] as? String ?? ""),
                format["hasUrl"] as? Bool != nil,
                format["hasCipher"] as? Bool != nil,
                format["hasIndexRange"] as? Bool != nil,
                format["hasInitRange"] as? Bool != nil,
                format["hdr"] as? Bool != nil
          else { return false }
          if let codec = format["codec"] as? String, codec.utf8.count > 64 { return false }
          for key in ["colorPrimaries", "colorTransfer", "colorMatrix"] {
            if let value = format[key] as? String, value.utf8.count > 24 { return false }
          }
        }
      } else if object["adaptiveFormats"] != nil {
        return false
      }
      guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else {
        return false
      }

      let destination = cache.appendingPathComponent("reacttube-playback-status.json")
      do {
        try data.write(to: destination, options: .atomic)
        return true
      } catch {
        return false
      }
    }

    Function("unregisterPrefix") { (prefix: String) in
      self.server.unregister(prefix: prefix)
      self.clearPending(prefix: prefix)
    }

    Function("registerText") { (path: String, body: String, contentType: String) in
      self.server.registerText(path: path, body: body, contentType: contentType)
    }

    Function("registerStreamPrefix") { (prefix: String) in
      self.lock.lock()
      self.registeredPrefixes.insert(prefix)
      self.lock.unlock()
      self.server.registerStreamPrefix(prefix) { [weak self] path, completion in
        guard let self else {
          completion(.failure(.unavailable(status: 503, message: "Media server is gone")))
          return
        }

        self.lock.lock()
        guard self.registeredPrefixes.contains(where: { path == $0 || path.hasPrefix($0 + "/") }) else {
          self.lock.unlock()
          completion(.failure(.unavailable(status: 503, message: "Media stream stopped")))
          return
        }
        let requestId = self.nextRequestId
        self.nextRequestId += 1
        self.pending[requestId] = (path: path, completion: completion)
        self.lock.unlock()

        self.sendEvent("onSegmentRequest", [
          "requestId": requestId,
          "path": path
        ])
      }
    }

    Function("respondToSegment") { (requestId: Int, data: Uint8Array, contentType: String) in
      guard let completion = self.takePending(requestId) else {
        // The request already timed out or its stream was removed.
        return
      }

      // Copy while the JavaScript buffer is valid.
      let bytes = Data(bytes: data.rawPointer, count: data.byteLength)

      completion(.success(MediaServerResponse(data: bytes, contentType: contentType)))
    }

    Function("failSegment") { (requestId: Int, status: Int, message: String) in
      guard let completion = self.takePending(requestId) else {
        return
      }

      if status == 404 {
        completion(.failure(.notFound))
      } else {
        completion(.failure(.unavailable(status: status, message: message)))
      }
    }

    Function("isRunning") { () -> Bool in
      self.server.port != nil
    }
  }

  private func takePending(_ requestId: Int) -> ((Result<MediaServerResponse, MediaServerError>) -> Void)? {
    lock.lock()
    defer { lock.unlock() }
    return pending.removeValue(forKey: requestId)?.completion
  }

  /// Finish removed requests immediately instead of waiting for their timeout.
  private func clearPending(prefix: String? = nil) {
    lock.lock()
    if let prefix {
      registeredPrefixes = registeredPrefixes.filter { $0 != prefix && !$0.hasPrefix(prefix + "/") }
    } else {
      registeredPrefixes.removeAll()
    }
    let open = pending.filter { _, request in
      guard let prefix else { return true }
      return request.path == prefix || request.path.hasPrefix(prefix + "/")
    }
    for id in open.keys { pending.removeValue(forKey: id) }
    lock.unlock()

    for request in open.values {
      request.completion(.failure(.unavailable(status: 503, message: "Media server stopped")))
    }
  }
}
