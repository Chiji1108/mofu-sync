import type { Media } from './schema.ts'

// What a browser can tell of a file before it is sent: what kind it is,
// how large it is on screen and how long it lasts, and a small image to
// show first. All of it is the browser's own: Mofu does nothing to a file.

export type Described = { kind: 'image' | 'video' | 'audio' | 'file'; media: Media; poster: Blob | null }

export async function describe(file: File): Promise<Described> {
  if (file.type.startsWith('image/')) {
    const image = await createImageBitmap(file)
    return { kind: 'image', media: { width: image.width, height: image.height }, poster: await small(image, image.width, image.height) }
  }
  if (file.type.startsWith('video/')) {
    const video = await loaded(document.createElement('video'), file, 'loadeddata')
    const media = { width: video.videoWidth, height: video.videoHeight, seconds: video.duration }
    // The first frame, as the poster.
    const poster = await small(video, video.videoWidth, video.videoHeight)
    URL.revokeObjectURL(video.src)
    return { kind: 'video', media, poster }
  }
  if (file.type.startsWith('audio/')) {
    const audio = await loaded(document.createElement('audio'), file, 'loadedmetadata')
    URL.revokeObjectURL(audio.src)
    return { kind: 'audio', media: { seconds: audio.duration }, poster: null }
  }
  return { kind: 'file', media: {}, poster: null }
}

function loaded<E extends HTMLMediaElement>(element: E, file: File, event: 'loadeddata' | 'loadedmetadata') {
  return new Promise<E>((resolve, reject) => {
    element.muted = true
    element.preload = 'auto'
    element.addEventListener(event, () => resolve(element), { once: true })
    element.addEventListener('error', () => reject(element.error), { once: true })
    element.src = URL.createObjectURL(file)
  })
}

// At most 320 pixels on its longer side.
async function small(source: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, 320 / Math.max(width, height))
  const canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale))
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas.convertToBlob({ type: 'image/webp', quality: 0.7 })
}
