import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/server/db/prisma";

let ensured = false;

export async function ensurePartialIndexes(): Promise<void> {
  if (ensured) return;
  const sqlPath = path.join(process.cwd(), "prisma/sql/partial-indexes.sql");
  const sql = fs.readFileSync(sqlPath, "utf8");
  await prisma.$executeRawUnsafe(sql);
  ensured = true;
}
