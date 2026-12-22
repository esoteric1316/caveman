import { desktopCapturer, screen, type NativeImage } from 'electron';
import type { ToolOutput } from '@shared/types';

/** One picture of the primary display, at most maxWidth pixels wide. */
export async function capturePrimary(
  maxWidth: number,
): Promise<{ image: NativeImage; name: string }> {
  const primary = screen.getPrimaryDisplay();
  const scale = Math.min(1, maxWidth / primary.size.width);
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.round(primary.size.width * scale),
      height: Math.round(primary.size.height * scale),
    },
  });
  const source = sources.find((s) => s.display_id === String(primary.id)) ?? sources[0];
  if (!source || source.thumbnail.isEmpty())
    throw new Error('No screen could be captured. Check the OS screen recording permission.');
  return { image: source.thumbnail, name: source.name };
}

/** The take_screenshot tool: a JPEG, plus window titles for models that cannot see. */
export async function screenshotForModel(maxWidth = 1280): Promise<ToolOutput> {
  const { image } = await capturePrimary(maxWidth);
  let titles: string[] = [];
  try {
    const windows = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 0, height: 0 },
    });
    titles = windows.map((w) => w.name).filter((n) => n && n !== 'DOCTOR');
  } catch {
    /* the picture is enough */
  }
  const { width, height } = image.getSize();
  return {
    text:
      `Screenshot of the primary display (${width}×${height}).` +
      (titles.length ? ` Open windows: ${titles.slice(0, 30).join(' | ')}` : ''),
    image: `data:image/jpeg;base64,${image.toJPEG(72).toString('base64')}`,
  };
}
