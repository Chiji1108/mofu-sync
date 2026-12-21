export type Media = { width?: number; height?: number; seconds?: number }

// What a browser can tell of a file before it is sent: what kind it is,
// how large it is on screen and how long it lasts, and a small image to
// show first. All of it is the browser's own: Mofu does nothing to a file.

export type Described = { kind: 'image' | 'video' | 'audio' | 'file'; media: Media; poster: Blob | null }

export async function describe(file: File): Promise<Described> {
  try {
    return await read(file)
  } catch {
    // A file the browser cannot read as what it says it is, is sent as a file like any other.
    return { kind: 'file', media: {}, poster: null }
  }
}

async function read(file: File): Promise<Described> {
  if (file.type.startsWith('image/')) {
    const image = await createImageBitmap(file)
    return {
      kind: 'image',
      media: { width: image.width, height: image.height },
      poster: await small(image, image.width, image.height),
    }
  }
  if (file.type.startsWith('video/')) {
    return loaded(document.createElement('video'), file, 'loadeddata', async (video) => ({
      kind: 'video',
      media: { width: video.videoWidth, height: video.videoHeight, seconds: video.duration },
      // The first frame, as the poster.
      poster: await small(video, video.videoWidth, video.videoHeight),
    }))
  }
  if (file.type.startsWith('audio/')) {
    return loaded(document.createElement('audio'), file, 'loadedmetadata', (audio) => ({
      kind: 'audio',
      media: { seconds: audio.duration },
      poster: null,
    }))
  }
  return { kind: 'file', media: {}, poster: null }
}

// The element reads the file through a URL, which is released whatever comes of it.
async function loaded<E extends HTMLMediaElement>(
  element: E,
  file: File,
  event: 'loadeddata' | 'loadedmetadata',
  then: (element: E) => Described | Promise<Described>,
) {
  const url = URL.createObjectURL(file)
  try {
    await new Promise<void>((resolve, reject) => {
      element.muted = true
      element.preload = 'auto'
      element.addEventListener(event, () => resolve(), { once: true })
      element.addEventListener('error', () => reject(element.error), { once: true })
      element.src = url
    })
    return await then(element)
  } finally {
    element.removeAttribute('src')
    URL.revokeObjectURL(url)
  }
}

// At most 320 pixels on its longer side.
async function small(source: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, 320 / Math.max(width, height))
  const canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale))
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas.convertToBlob({ type: 'image/webp', quality: 0.7 })
}
