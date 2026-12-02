import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const MAX_PRODUCT_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

function detectedImageType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) return "image/png";
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) return "image/webp";
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) return "image/gif";
  return null;
}

async function isVerifiedLocalImage(image: string): Promise<boolean> {
  if (!/^\/(?:images|uploads)\/[a-zA-Z0-9._/-]+\.(?:jpe?g|png|webp|gif)$/i.test(image) || image.includes("..")) {
    return false;
  }

  const publicRoot = path.resolve(process.cwd(), "public");
  const filePath = path.resolve(publicRoot, image.slice(1));
  if (!filePath.startsWith(publicRoot + path.sep)) return false;

  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile() || fileStat.size === 0 || fileStat.size > MAX_PRODUCT_IMAGE_BYTES) return false;
    const bytes = await readFile(filePath);
    return Boolean(detectedImageType(bytes));
  } catch {
    return false;
  }
}

async function isVerifiedBlobImage(url: URL): Promise<boolean> {
  if (url.protocol !== "https:" || !url.hostname.endsWith(".blob.vercel-storage.com")) return false;

  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return false;

    const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const length = Number(response.headers.get("content-length"));
    if (
      !contentType ||
      !ALLOWED_IMAGE_TYPES.has(contentType) ||
      (Number.isFinite(length) && length > MAX_PRODUCT_IMAGE_BYTES) ||
      !response.body
    ) {
      await response.body?.cancel();
      return false;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_PRODUCT_IMAGE_BYTES) {
        await reader.cancel();
        return false;
      }
      chunks.push(value);
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return detectedImageType(bytes) === contentType;
  } catch {
    return false;
  }
}

async function isValidProductImageUrl(image: string): Promise<boolean> {
  if (image.startsWith("/") && await isVerifiedLocalImage(image)) return true;

  let url: URL;
  try {
    url = new URL(image);
  } catch {
    return false;
  }

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.search.length > 2000
  ) return false;

  if (url.hostname === "images.unsplash.com" || url.hostname === "images.pexels.com") return true;
  return url.hostname.endsWith(".blob.vercel-storage.com") && isVerifiedBlobImage(url);
}

export async function areValidProductImageUrls(
  images: string[],
  unchangedExistingUrls: string[] = [],
): Promise<boolean> {
  const existingUrls = new Set(unchangedExistingUrls);
  // Bound parallel reads so a product with many large images stays within
  // serverless memory and execution limits. Preserve a product's exact legacy
  // image URLs when an admin changes unrelated product details.
  for (let index = 0; index < images.length; index += 3) {
    const results = await Promise.all(
      images.slice(index, index + 3).map((image) =>
        existingUrls.has(image) ? true : isValidProductImageUrl(image)
      ),
    );
    if (results.some((valid) => !valid)) return false;
  }
  return true;
}
