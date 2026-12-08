import { NextResponse } from "next/server";
import { prisma } from "@/server/db/prisma";
import { getRedis } from "@/server/queue/redis";

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    const pong = await getRedis().ping();
    return NextResponse.json({ status: "ok", db: "up", redis: pong === "PONG" ? "up" : pong });
  } catch (err) {
    return NextResponse.json(
      { status: "degraded", error: err instanceof Error ? err.message : "Health check failed" },
      { status: 503 }
    );
  }
}
