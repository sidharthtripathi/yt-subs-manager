export default function TermsPage() {
  return (
    <main className="mx-auto max-w-2xl space-y-4 px-6 py-16 text-slate-200">
      <h1 className="text-3xl font-bold text-white">Terms</h1>
      <p>
        SubSplit moves or removes YouTube subscriptions only after you stage them and confirm. A move
        unsubscribes the source channel only after the target subscription is verified on YouTube.
      </p>
      <p>
        YouTube enforces its own API quotas and account limits. SubSplit pauses migrations when
        a limit is reached and resumes when quota is available.
      </p>
      <p>
        Self-hosted BYOK instances use your Google Cloud project quota. You are
        responsible for complying with the YouTube API Terms of Service.
      </p>
    </main>
  );
}
