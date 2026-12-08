"use client";

import React from "react";
import { ExternalLink, ChevronDown } from "lucide-react";
import type { Slot, VideoPreview } from "@/lib/schemas";
import { useWorkbenchStore } from "@/stores/workbenchStore";

interface VideoPreviewListProps {
  slot: Slot;
  ytChannelId: string;
  videos: VideoPreview[];
}

function formatRelativeDate(iso: string): string {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "";
  const diffDays = Math.floor((Date.now() - time) / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "1 day ago";
  if (diffDays < 30) return `${diffDays} days ago`;
  const months = Math.floor(diffDays / 30);
  if (months === 1) return "1 month ago";
  if (months < 12) return `${months} months ago`;
  const years = Math.floor(months / 12);
  return years === 1 ? "1 year ago" : `${years} years ago`;
}

export function VideoPreviewList({ slot, ytChannelId, videos }: VideoPreviewListProps) {
  const key = `${slot}:${ytChannelId}`;
  const visibleCount = useWorkbenchStore((s) => s.videoVisibleCount[key] ?? 3);
  const showMoreVideos = useWorkbenchStore((s) => s.showMoreVideos);

  if (videos.length === 0) {
    return (
      <div className="ml-8 mt-2 rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2 text-xs text-slate-400">
        No public recent uploads found via RSS.
      </div>
    );
  }

  const visibleVideos = videos.slice(0, visibleCount);
  const remaining = videos.length - visibleVideos.length;

  return (
    <div className="ml-6 mt-2 space-y-1.5 border-l border-slate-800 pl-3">
      {visibleVideos.map((video) => (
        <a
          key={video.videoId}
          href={video.url}
          target="_blank"
          rel="noreferrer"
          className="group flex items-center gap-2.5 rounded-lg border border-slate-800/70 bg-slate-950/70 p-2 transition hover:border-indigo-500/40 hover:bg-slate-900"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={video.thumbnailUrl}
            alt={video.title}
            className="h-11 w-20 shrink-0 rounded object-cover"
          />
          <div className="min-w-0 flex-1">
            <p className="line-clamp-1 text-xs font-medium text-slate-200 group-hover:text-white">
              {video.title}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              {formatRelativeDate(video.publishedAt)}
            </p>
          </div>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-500 group-hover:text-indigo-400" />
        </a>
      ))}

      {remaining > 0 && (
        <button
          type="button"
          onClick={() => showMoreVideos(slot, ytChannelId)}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-indigo-300 transition hover:bg-indigo-500/10 hover:text-indigo-200"
        >
          <ChevronDown className="h-3.5 w-3.5" />
          Show more videos (+{Math.min(6, remaining)} of {remaining} remaining)
        </button>
      )}
    </div>
  );
}
