import profileConfig from '@zero/server/mailbox-profile';

const { photoMaxBytes, photoTypes } = profileConfig;
const MB = 1024 * 1024;

export const photoAccept = Object.keys(photoTypes).join(',');
export const photoLimitMb = photoMaxBytes / MB;
/** Set when the file is too large to use, in whole MB. */
export const tooLargeMb = (file: File) =>
  file.size > photoMaxBytes ? Math.ceil(file.size / MB) : null;

/** The longest side it is ever shown at, for sharp screens. */
const SIDE = 512;

/**
 * The middle square of a picture, drawn again. That leaves out all the file carried besides the
 * picture, such as where it was taken.
 */
export const squarePhoto = async (file: File): Promise<Blob> => {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const from = Math.min(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.min(from, SIDE);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No canvas');
    // A JPEG has no transparency; without this it turns black.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const [x, y] = [(image.naturalWidth - from) / 2, (image.naturalHeight - from) / 2];
    context.drawImage(image, x, y, from, from, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Not drawn'))),
        'image/jpeg',
        0.9,
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
};

/** Saves the mailbox's photo, or removes it. */
export const savePhoto = async (connectionId: string, photo: Blob | null) => {
  const response = await fetch(
    `${import.meta.env.VITE_PUBLIC_BACKEND_URL}/api/mailbox-photos/${connectionId}`,
    { credentials: 'include', ...(photo ? { method: 'POST', body: photo } : { method: 'DELETE' }) },
  );
  if (!response.ok) throw new Error(`Photo: HTTP ${response.status}`);
};
