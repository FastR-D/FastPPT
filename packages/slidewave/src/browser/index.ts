export {
  SLIDEWAVE_CAPTURE_PROTOCOL_VERSION,
  isSlidewaveCaptureMessage,
  negotiateSnapshotVersion,
  type SlidewaveCaptureCompleted,
  type SlidewaveCaptureFailed,
  type SlidewaveCaptureMessage,
  type SlidewaveCaptureReady,
  type SlidewaveCaptureRequest,
  type SlidewavePreviewState,
} from './protocol.js'
export { CaptureBridge, isCaptureMessageFromFrame, postCaptureRequest } from './capture-bridge.js'
