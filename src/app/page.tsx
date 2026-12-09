import Link from "next/link";
import { ArrowRight, Clock, FolderTree, Lock, ShieldCheck, Sparkles } from "lucide-react";
import { TrustHeader } from "@/components/layout/TrustHeader";

export default function HomePage() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <TrustHeader />

      <main className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
        <div className="mx-auto max-w-3xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3.5 py-1 text-xs font-medium text-indigo-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            Ephemeral, Privacy-First YouTube Subscription Workbench
          </div>

          <h1 className="mt-6 text-4xl font-extrabold tracking-tight text-white sm:text-5xl">
            Split your YouTube subscriptions cleanly across two Google accounts.
          </h1>

          <p className="mt-5 text-lg leading-relaxed text-slate-300">
            Connect two accounts side-by-side. SubSplit reads each channel&apos;s recent uploads
            via public RSS (0 API quota), groups them into clean AI folders, and safely migrates
            selected folders or channels without ever leaving you unsubscribed.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            <Link
              href="/workbench"
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-6 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-500/20 transition hover:bg-indigo-500"
            >
              Launch Split Workbench
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          <p className="mt-6 text-sm text-slate-500">
            <a className="underline" href="/privacy">Privacy</a>
            {" · "}
            <a className="underline" href="/terms">Terms</a>
            {" · "}
            <a className="underline" href="/youtube-api">YouTube API disclosure</a>
          </p>
        </div>

        <div className="mt-16 grid gap-6 md:grid-cols-3">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <div className="inline-flex rounded-xl bg-indigo-500/15 p-2.5 text-indigo-400">
              <Sparkles className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-base font-semibold text-white">
              1. Content-Grounded AI Folders
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              Channels are classified from their latest 5–8 video uploads—not stale channel bios.
              Expand any channel to preview 3 recent videos immediately (or up to 15 inline).
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <div className="inline-flex rounded-xl bg-emerald-500/15 p-2.5 text-emerald-400">
              <FolderTree className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-base font-semibold text-white">
              2. Insert-Before-Delete Safety
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              SubSplit always subscribes on the target account first and only unsubscribes from the
              source after confirmation, respecting YouTube&apos;s 75/day limit with resumable
              batches.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <div className="inline-flex rounded-xl bg-amber-500/15 p-2.5 text-amber-400">
              <Clock className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-base font-semibold text-white">
              3. 72-Hour Auto-Revocation
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              Requests strictly <code className="text-slate-200">youtube.force-ssl</code> (no
              email, Drive, or Contacts). Tokens are AES-256-GCM encrypted and automatically revoked
              at Google after 72 hours of inactivity.
            </p>
          </div>
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-center gap-6 rounded-2xl border border-slate-800/80 bg-slate-900/40 px-6 py-4 text-xs text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5 text-emerald-400" />
            AES-256-GCM Encrypted Tokens
          </span>
          <span>•</span>
          <span>No Gmail / Drive / Profile Scopes</span>
          <span>•</span>
          <span>One-Click Instant Revoke &amp; Wipe</span>
        </div>
      </main>
    </div>
  );
}
