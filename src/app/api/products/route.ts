import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/lib/db";
import { mapProduct } from "@/lib/product-mapper";
import { areValidProductImageUrls } from "@/lib/product-image-validation";
import { makeSlug } from "@/lib/security";
import { getSessionTokenFromRequest, getSessionUserFromToken } from "@/lib/session";

// Public product listing (GET) plus admin-only product creation (POST).
// includeHidden is only honored for authenticated admins, so hidden/draft
// products never leak to anonymous storefront requests.
export const revalidate = 60;

const productSchema = z.object({
  title: z.string().min(2).max(200),
  description: z.string().min(4).max(10000),
  category: z.string().trim().optional(),
  priceCents: z.number().int().positive(),
  salePriceCents: z.number().int().positive().optional().nullable(),
  images: z
    .array(
      z
        .string()
        .min(1)
        .refine((value) => value.startsWith("/") || /^https?:\/\//i.test(value), {
          message: "Ungültige Bildquelle.",
        })
    )
    .min(1)
    .max(12),
  isHidden: z.boolean().optional(),
}).superRefine((data, context) => {
  if (data.salePriceCents != null && data.salePriceCents >= data.priceCents) {
    context.addIssue({ code: "custom", path: ["salePriceCents"], message: "Der Aktionspreis muss unter dem Normalpreis liegen." });
  }
});


export async function GET(request: Request) {
  const url = new URL(request.url);
  const requestedIncludeHidden = url.searchParams.get("includeHidden") === "1";
  const requestingUser = requestedIncludeHidden
    ? await getSessionUserFromToken(getSessionTokenFromRequest(request))
    : null;
  const includeHidden = requestedIncludeHidden && requestingUser?.role === "ADMIN";

  // Callers that only need a known set of products (e.g. resolving a guest
  // cart) can pass ?ids=a,b,c to skip fetching the entire catalog.
  const idsParam = url.searchParams.get("ids");
  if (idsParam) {
    const ids = idsParam.split(",").map((id) => id.trim()).filter(Boolean);
    const products = await db.product.findMany({
      where: { id: { in: ids }, isHidden: false, deletedAt: null },
      include: { images: true, category: true },
    });

    return NextResponse.json(
      { products: products.map(mapProduct).map(stripPrivateProductFields), categories: [] },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const products = await db.product.findMany({
    where: includeHidden ? { deletedAt: null } : { isHidden: false, deletedAt: null },
    include: { images: true, category: true },
    orderBy: { createdAt: "desc" },
  });

  const categories = await db.category.findMany({
    orderBy: { name: "asc" },
    select: { id: true, name: true, slug: true },
  });

  return NextResponse.json(
    { products: products.map(mapProduct).map((product) => {
      if (includeHidden) return product;
      return stripPrivateProductFields(product);
    }), categories },
    {
      headers: {
        "Cache-Control": includeHidden
          ? "private, no-store"
          : "public, s-maxage=60, stale-while-revalidate=300",
      },
    },
  );
}

function stripPrivateProductFields<T extends { clicks: number; isHidden?: boolean }>(product: T) {
  const { clicks, isHidden, ...publicProduct } = product;
  void clicks;
  void isHidden;
  return publicProduct;
}

export async function POST(request: Request) {
  const user = await getSessionUserFromToken(getSessionTokenFromRequest(request));
  if (!user || user.role !== "ADMIN") {
    return NextResponse.json({ error: "Nicht autorisiert." }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = productSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: "Ungültige Produktdaten." }, { status: 400 });
  }

  const data = parsed.data;
  if (!(await areValidProductImageUrls(data.images))) {
    return NextResponse.json({ error: "Mindestens ein Produktbild ist nicht verfügbar oder kein unterstütztes Bild." }, { status: 400 });
  }
  const baseSlug = makeSlug(data.title);
  const slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;

  let categoryId: string | undefined;
  const categoryName = data.category?.trim();
  if (categoryName) {
    const category = await db.category.upsert({
      where: { slug: makeSlug(categoryName) },
      create: { name: categoryName, slug: makeSlug(categoryName) },
      update: { name: categoryName },
    });
    categoryId = category.id;
  }

  const created = await db.product.create({
    data: {
      slug,
      title: data.title,
      description: data.description,
      categoryId,
      priceCents: data.priceCents,
      salePriceCents: data.salePriceCents ?? null,
      isHidden: data.isHidden ?? false,
      images: {
        create: data.images.map((url, index) => ({ url, sortOrder: index })),
      },
    },
    include: { images: true, category: true },
  });

  return NextResponse.json({ product: mapProduct(created) }, { status: 201 });
}
