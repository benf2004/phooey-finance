export function downloadBytes(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(
    new Blob([Uint8Array.from(bytes).buffer], { type: "application/pdf" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function prepareLogo(file: File): Promise<Blob> {
  if (!["image/png", "image/jpeg"].includes(file.type))
    throw new Error("Choose a PNG or JPEG logo");
  if (file.size > 10000000)
    throw new Error("Choose an image smaller than 10 MB");
  const image = await createImageBitmap(file);
  try {
    let scale = Math.min(1, 1000 / image.width, 1000 / image.height);
    for (let attempt = 0; attempt < 6; attempt++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas
        .getContext("2d")!
        .drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, file.type, 0.85),
      );
      if (blob && blob.size <= 262144) return blob;
      scale *= 0.65;
    }
    throw new Error("This image could not be resized below 256 KiB");
  } finally {
    image.close();
  }
}
