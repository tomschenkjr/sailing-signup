import { supabase } from './supabase';

export const imageBucket = supabase.storage.from('faq-images');
export const imageTypes = 'image/jpeg,image/png,image/webp';
const validTypes = imageTypes.split(',');
const maxBytes = 2 * 1024 * 1024;

async function resizeImage(file: File): Promise<Blob> {
  if (!validTypes.includes(file.type)) throw new Error('Choose a JPG, PNG, or WebP image.');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot resize the photo.');
    const outputType = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    for (const [limit, quality] of [[1600, .86], [1600, .72], [1200, .72], [800, .7]]) {
      const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, outputType, quality));
      if (blob && blob.size <= maxBytes && validTypes.includes(blob.type)) return blob;
    }
    throw new Error('This photo could not be resized below 2 MB.');
  } finally {
    bitmap.close();
  }
}

export async function uploadAndAttachImage(path: string, file: File, attach: () => Promise<unknown>,
  isAttached: () => Promise<boolean>) {
  const body = await resizeImage(file);
  try {
    const { error } = await imageBucket.upload(path, body, { contentType: body.type });
    if (error) throw error;
    await attach();
  } catch (error) {
    // A failed response may mean the attachment committed. Delete only after
    // a successful read confirms that this new path is unused.
    try {
      if (!await isAttached()) await imageBucket.remove([path]);
    } catch {
      // Preserve the original failure. The link could not be verified.
    }
    throw error;
  }
}
