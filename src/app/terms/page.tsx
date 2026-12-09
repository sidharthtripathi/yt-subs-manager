export default function TermsPage() {
  return (
    <main className="mx-auto max-w-2xl space-y-4 px-6 py-16 text-slate-200">
      <h1 className="text-3xl font-bold text-white">Terms</h1>
      <p>
        SubSplit moves or removes YouTube subscriptions only after you stage them and confirm. A move
        unsubscribes the source channel only after the target subscription is verified on YouTube.
      </p>
      <p>
        The free workspace can migrate 50 channels. A Migration Pass is a one-time 30-day entitlement for
        that workspace, not a subscription. YouTube enforces its own quota and per-channel insert limits;
        SubSplit pauses and resumes inside those limits.
      </p>
      <p>
        Self-hosted BYOK instances use your Google Cloud project quota and skip the paid gate. You are
        responsible for complying with the YouTube API Terms of Service.
      </p>
    </main>
  );
}
