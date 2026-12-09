import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/server/db/prisma";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { handleApiError } from "@/server/middleware/apiError";
import { ValidationError } from "@/lib/errors";

function csvEscape(value: unknown): string {
  const text = value == null ? "" : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  try {
    const workspace = await requireWorkspaceSession();
    const { jobId } = await context.params;
    const job = await prisma.migrationJob.findFirst({
      where: { id: jobId, workspaceId: workspace.id },
      include: { items: { orderBy: { id: "asc" } } },
    });
    if (!job) throw new ValidationError("Migration job not found.");

    const receipt = {
      jobId: job.id,
      status: job.status,
      sourceYoutubeChannelId: job.sourceYoutubeChannelId,
      targetYoutubeChannelId: job.targetYoutubeChannelId,
      sourceSnapshot: job.sourceSnapshot,
      targetSnapshot: job.targetSnapshot,
      items: job.items.map((item) => ({
        ytChannelId: item.ytChannelId,
        channelTitle: item.channelTitle,
        action: item.action,
        status: item.status,
        sourceSubscriptionId: item.sourceSubscriptionId,
        targetSubscriptionId: item.targetSubscriptionId,
        lastError: item.lastError,
      })),
    };

    const format = req.nextUrl.searchParams.get("format") === "csv" ? "csv" : "json";
    if (format === "json") {
      return new NextResponse(JSON.stringify(receipt, null, 2), {
        headers: {
          "Content-Type": "application/json",
          "Content-Disposition": `attachment; filename="subsplit-receipt-${job.id}.json"`,
        },
      });
    }

    const lines = [
      ["channelTitle", "ytChannelId", "action", "status", "sourceSubscriptionId", "targetSubscriptionId", "lastError"].join(","),
      ...receipt.items.map((item) =>
        [
          item.channelTitle,
          item.ytChannelId,
          item.action,
          item.status,
          item.sourceSubscriptionId,
          item.targetSubscriptionId,
          item.lastError,
        ].map(csvEscape).join(",")
      ),
    ];
    return new NextResponse(lines.join("\n"), {
      headers: {
        "Content-Type": "text/csv",
        "Content-Disposition": `attachment; filename="subsplit-receipt-${job.id}.csv"`,
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
