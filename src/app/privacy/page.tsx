export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-2xl space-y-4 px-6 py-16 text-slate-200">
      <h1 className="text-3xl font-bold text-white">Privacy Policy</h1>
      <p>
        SubSplit is a temporary workspace for moving YouTube subscriptions between Google accounts you
        connect. There is no password account. A signed cookie identifies the workspace.
      </p>
      <p>
        We store OAuth access and refresh tokens encrypted with AES-256-GCM, the subscription lists you
        import, and optional notification email you type in. Public channel RSS metadata is cached without
        your identity. We do not request your email, profile, or YouTube watch history from Google.
      </p>
      <p>
        Tokens are revoked and workspace rows are deleted 72 hours after the last activity once no
        migration is running, and always within 30 days of creation. You can wipe everything immediately
        from the workbench.
      </p>
      <p>YouTube and Google are trademarks of Google LLC. SubSplit uses the YouTube Data API.</p>
    </main>
  );
}
