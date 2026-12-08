import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { AppError } from "@/lib/errors";

export function handleApiError(err: unknown): NextResponse {
  if (err instanceof AppError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: err.statusCode }
    );
  }

  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  console.error("[API Error]", err instanceof Error ? err.message : "Unknown error");
  return NextResponse.json(
    { error: "Internal server error", code: "INTERNAL_ERROR" },
    { status: 500 }
  );
}
