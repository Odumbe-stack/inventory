export async function prepareProductImageFile(file: File): Promise<File> {
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (!allowed.includes(file.type)) {
    throw new Error('Please choose a JPG, PNG, WebP, or GIF image.');
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Image must be smaller than 10 MB.');
  }

  // Keep small files & animated GIFs untouched
  if (file.type === 'image/gif' || file.size <= 350 * 1024) {
    return file;
  }

  return new Promise<File>((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 900;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve(file);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const outputType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objectUrl);
            if (!blob || blob.size >= file.size) {
              resolve(file);
              return;
            }
            const ext = outputType === 'image/png' ? '.png' : '.jpg';
            const cleanName = (file.name || 'product').replace(/\.[^.]+$/, '') + ext;
            resolve(new File([blob], cleanName, { type: outputType }));
          },
          outputType,
          0.84
        );
      } catch {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

export async function uploadProductImage(
  file: File,
  apiFetch: <T>(path: string, opts?: RequestInit) => Promise<T>
): Promise<string> {
  const prepared = await prepareProductImageFile(file);
  const formData = new FormData();
  formData.append('file', prepared);
  const res = await apiFetch<{ data: { imageUrl: string } }>('/products/images', {
    method: 'POST',
    body: formData,
  });
  return res.data.imageUrl;
}

export interface AiImageFetchResult {
  imageUrl: string;
  sourceUrl?: string;
  sourceTitle?: string;
}

export async function fetchProductImageViaAi(
  params: {
    productId?: string;
    productName: string;
    sku?: string;
    categoryName?: string;
    customQuery?: string;
    saveToProduct?: boolean;
  },
  apiFetch: <T>(path: string, opts?: RequestInit) => Promise<T>
): Promise<AiImageFetchResult> {
  const res = await apiFetch<{ data: AiImageFetchResult }>('/products/fetch-image-ai', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  return res.data;
}
