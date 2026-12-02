import { del } from "@vercel/blob";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextResponse } from "next/server";
import { z } from "zod";

import { storeProductImage } from "@/lib/image-storage";
import { checkRateLimit } from "@/lib/rate-limit";
import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";

export const runtime = "nodejs";

const imageTypes = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
} as const;

const clientUploadPayload = z.object({ scope: z.enum(["product", "avatar"]) });

function detectImageType(buffer: Buffer): { extension: string; contentType: string } | null {
  if (buffer.length < 12) return null;

  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;
  const isWebp =
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50;
  const isGif =
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61;

  if (isJpeg) return { extension: ".jpg", contentType: "image/jpeg" };
  if (isPng) return { extension: ".png", contentType: "image/png" };
  if (isWebp) return { extension: ".webp", contentType: "image/webp" };
  if (isGif) return { extension: ".gif", contentType: "image/gif" };
  return null;
}

async function authorizeUpload(request: Request, scope: "product" | "avatar") {
  const user = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  if (!user || (scope === "product" && user.role !== "ADMIN")) return null;

  const rateLimit = await checkRateLimit({
    namespace: `upload-${scope}`,
    identifier: user.id,
    limit: scope === "avatar" ? 5 : 20,
    windowMs: 60 * 60 * 1000,
  });
  return rateLimit.limited ? null : user;
}

export async function POST(request: Request) {
  if (request.headers.get("content-type")?.includes("application/json")) {
    try {
      const body = (await request.json()) as HandleUploadBody;
      const result = await handleUpload({
        body,
        request,
        onBeforeGenerateToken: async (pathname, clientPayload) => {
          const parsed = clientUploadPayload.safeParse(
            clientPayload ? JSON.parse(clientPayload) : null,
          );
          if (!parsed.success) throw new Error("Ungültiger Upload-Typ.");

          const { scope } = parsed.data;
          const user = await authorizeUpload(request, scope);
          if (!user) throw new Error("Nicht autorisiert.");

          const prefix = scope === "product" ? "products/" : "avatars/";
          const extension = pathname.slice(pathname.lastIndexOf("/")).toLowerCase().replace(/^.*(\.[^.]+)$/, "$1");
          if (
            !pathname.startsWith(prefix) ||
            pathname.length > 180 ||
            !Object.hasOwn(imageTypes, extension)
          ) {
            throw new Error("Ungültiger Bildpfad oder Dateityp.");
          }

          return {
            allowedContentTypes: Object.values(imageTypes),
            maximumSizeInBytes: scope === "avatar" ? 3 * 1024 * 1024 : 8 * 1024 * 1024,
            addRandomSuffix: true,
            tokenPayload: JSON.stringify({ scope, userId: user.id }),
          };
        },
        onUploadCompleted: async ({ blob, tokenPayload }) => {
          const payload = clientUploadPayload.extend({ userId: z.string().min(1) }).safeParse(
            tokenPayload ? JSON.parse(tokenPayload) : null,
          );
          const prefix = payload.success && payload.data.scope === "product" ? "products/" : "avatars/";
          const declaredType = blob.contentType;
          const declaredExtension = Object.entries(imageTypes).find(([, type]) => type === declaredType)?.[0];
          const blobUrl = new URL(blob.url);
          if (
            !payload.success ||
            !blob.pathname.startsWith(prefix) ||
            !declaredExtension ||
            blob.pathname.slice(blob.pathname.lastIndexOf(".")).toLowerCase() !== declaredExtension ||
            blobUrl.protocol !== "https:" ||
            !blobUrl.hostname.endsWith(".blob.vercel-storage.com")
          ) {
            await del(blob.url);
            throw new Error("Ungültiger Upload.");
          }

          const response = await fetch(blob.url, { cache: "no-store" });
          if (!response.ok) {
            await del(blob.url);
            throw new Error("Upload konnte nicht geprüft werden.");
          }
          const bytes = Buffer.from(await response.arrayBuffer());
          const detected = detectImageType(bytes);
          if (
            bytes.length > 8 * 1024 * 1024 ||
            !detected ||
            detected.contentType !== declaredType ||
            detected.extension !== declaredExtension
          ) {
            await del(blob.url);
            throw new Error("Dateiinhalt stimmt nicht mit dem erlaubten Bildtyp überein.");
          }
        },
      });
      return NextResponse.json(result);
    } catch (error) {
      console.error("[uploads:client] Upload token or validation failed", {
        errorType: error instanceof Error ? error.name : "unknown",
      });
      return NextResponse.json(
        { error: "Upload konnte nicht vorbereitet oder geprüft werden. Bitte Dateityp und Blob-Speicher prüfen." },
        { status: 400 },
      );
    }
  }

  const user = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  if (!user) return NextResponse.json({ error: "Nicht autorisiert." }, { status: 401 });

  const formData = await request.formData();
  const scope = String(formData.get("scope") || "product");
  if (scope !== "product" && scope !== "avatar") {
    return NextResponse.json({ error: "Ungültiger Upload-Typ." }, { status: 400 });
  }
  const files = formData.getAll("files").filter((entry): entry is File => entry instanceof File);
  if (files.length === 0) return NextResponse.json({ error: "Keine Dateien erhalten." }, { status: 400 });
  if (scope === "product" && user.role !== "ADMIN") {
    return NextResponse.json({ error: "Nicht autorisiert." }, { status: 401 });
  }
  if (scope === "avatar" && files.length > 1) {
    return NextResponse.json({ error: "Für Avatar nur eine Datei erlaubt." }, { status: 400 });
  }
  if (scope === "product" && files.length > 12) {
    return NextResponse.json({ error: "Maximal 12 Bilder pro Upload." }, { status: 400 });
  }

  const rateLimit = await checkRateLimit({
    namespace: `upload-${scope}`,
    identifier: user.id,
    limit: scope === "avatar" ? 5 : 20,
    windowMs: 60 * 60 * 1000,
  });
  if (rateLimit.limited) {
    return NextResponse.json({ error: "Zu viele Uploads. Bitte später erneut versuchen." }, {
      status: 429,
      headers: { "Retry-After": String(rateLimit.retryAfterSeconds) },
    });
  }

  const uploadedUrls: string[] = [];
  try {
    for (const file of files) {
      const maxBytes = scope === "avatar" ? 3 * 1024 * 1024 : 8 * 1024 * 1024;
      if (file.size > maxBytes) {
        return NextResponse.json({ error: `Datei '${file.name}' ist zu groß (max. ${scope === "avatar" ? "3" : "8"}MB).` }, { status: 400 });
      }
      const buffer = Buffer.from(await file.arrayBuffer());
      const imageType = detectImageType(buffer);
      if (!imageType) {
        return NextResponse.json({ error: `Datei '${file.name}' ist kein unterstütztes Bildformat.` }, { status: 400 });
      }
      uploadedUrls.push(await storeProductImage(file.name, buffer, imageType.extension, imageType.contentType));
    }
  } catch (error) {
    console.error("[uploads:store] Upload storage failed", {
      errorType: error instanceof Error ? error.name : "unknown",
    });
    return NextResponse.json({ error: "Upload fehlgeschlagen. Bitte später erneut versuchen." }, { status: 500 });
  }

  return NextResponse.json({ urls: uploadedUrls });
}
