import { useEffect, useRef } from 'react';
import { useApp } from '../state/store';

/** Small mirrored preview of the (single, shared) camera stream. */
export function WebcamPreview(): React.JSX.Element | null {
  const stream = useApp((s) => s.cameraStream);
  const show = useApp((s) => s.settings.showWebcamPreview);
  const tracking = useApp((s) => s.faceTrackingActive);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;
    video.srcObject = stream;
    void video.play().catch(() => undefined);
    return () => {
      video.pause();
      video.srcObject = null;
    };
  }, [stream, show]);

  if (!stream || !show) return null;
  return (
    <figure className="webcam-preview">
      <video ref={videoRef} muted playsInline />
      <figcaption className="mono">
        {tracking ? 'tracking · local only' : 'camera · local only'}
      </figcaption>
    </figure>
  );
}
