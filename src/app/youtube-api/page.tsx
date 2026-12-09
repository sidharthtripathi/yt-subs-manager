export default function YouTubeApiDisclosurePage() {
  return (
    <main className="mx-auto max-w-2xl space-y-4 px-6 py-16 text-slate-200">
      <h1 className="text-3xl font-bold text-white">YouTube API disclosure</h1>
      <p>
        SubSplit uses the YouTube Data API to list, insert, and delete subscriptions on YouTube channels
        you connect with the <code>youtube.force-ssl</code> scope. Recent public uploads are read from
        YouTube RSS feeds and are not an API quota call.
      </p>
      <p>
        By connecting a Google account you also agree to the YouTube Terms of Service
        (https://www.youtube.com/t/terms) and the Google Privacy Policy
        (https://policies.google.com/privacy). You can revoke SubSplit&apos;s access at
        https://myaccount.google.com/permissions or with Disconnect &amp; Wipe Now inside the app.
      </p>
    </main>
  );
}
