import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

function resolveDatabaseUrl() {
  return (
    process.env.DATABASE_URL ||
    process.env.Alps3Dp_DATABASE_URL ||
    process.env.Alps3Dp_PRISMA_DATABASE_URL ||
    process.env.Alps3Dp_POSTGRES_URL ||
    process.env.PRISMA_DATABASE_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_URL_NON_POOLING ||
    ""
  );
}

const resolvedDatabaseUrl = resolveDatabaseUrl();
if (!process.env.DATABASE_URL && resolvedDatabaseUrl) {
  process.env.DATABASE_URL = resolvedDatabaseUrl;
}

const prisma = new PrismaClient();

async function main() {
  const adminEmail = process.env.ADMIN_EMAIL || "admin@alps3dp.ch";
  const adminPassword = process.env.ADMIN_PASSWORD;
  const adminFirstName = process.env.ADMIN_FIRST_NAME || "Alps3Dp";
  const adminLastName = process.env.ADMIN_LAST_NAME || "Admin";

  const existingAdmin = await prisma.user.findUnique({ where: { email: adminEmail } });
  if (existingAdmin) {
    if (existingAdmin.role !== "ADMIN") {
      throw new Error("Das Konto für ADMIN_EMAIL ist kein Admin und wird nicht automatisch hochgestuft.");
    }
    await prisma.user.update({
      where: { id: existingAdmin.id },
      data: {
        firstName: adminFirstName,
        lastName: adminLastName,
        salutation: "Herr",
        role: "ADMIN",
        emailVerifiedAt: existingAdmin.emailVerifiedAt || new Date(),
        ...(adminPassword ? { passwordHash: await bcrypt.hash(adminPassword, 12) } : {}),
      },
    });
  } else {
    if (!adminPassword || adminPassword.length < 12) {
      throw new Error("Setze ADMIN_PASSWORD mit mindestens 12 Zeichen, bevor du erstmals den Admin seedest.");
    }
    await prisma.user.create({
      data: {
      email: adminEmail,
      firstName: adminFirstName,
      lastName: adminLastName,
      salutation: "Herr",
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      passwordHash: await bcrypt.hash(adminPassword, 12),
      },
    });
  }

  await prisma.siteSetting.upsert({
    where: { key: "shipping_cents" },
    create: { key: "shipping_cents", value: "0" },
    update: {},
  });

  console.log("Seed complete. Admin user ensured; password is only replaced when ADMIN_PASSWORD is explicitly set.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
