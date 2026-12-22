function toJpeg(source: CanvasImageSource, w: number, h: number, maxWidth: number): string {
  const scale = Math.min(1, maxWidth / w);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not process the image');
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.7);
}

/** Shrinks a picture to a small JPEG data URL. */
export async function shrinkImage(dataUrl: string, maxWidth: number): Promise<string> {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  return toJpeg(image, image.naturalWidth, image.naturalHeight, maxWidth);
}

/** One frame of a running camera stream as a small JPEG data URL. */
export async function grabFrame(stream: MediaStream, maxWidth: number): Promise<string> {
  const track = stream.getVideoTracks()[0];
  if (!track) throw new Error('The camera is off');
  const video = document.createElement('video');
  try {
    video.muted = true;
    video.srcObject = new MediaStream([track]);
    await video.play();
    if (!video.videoWidth) throw new Error('The camera has no picture yet');
    return toJpeg(video, video.videoWidth, video.videoHeight, maxWidth);
  } finally {
    video.pause();
    video.srcObject = null;
  }
}

/** Decodes a base64 data URL (fetch() on data URLs is blocked by the page's security policy). */
export function dataUrlToBlob(dataUrl: string): Blob {
  const [head = '', data = ''] = dataUrl.split(',');
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: /^data:([^;]+)/.exec(head)?.[1] ?? 'image/jpeg' });
}
