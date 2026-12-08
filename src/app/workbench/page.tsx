import React, { Suspense } from "react";
import { WorkbenchShell } from "@/components/workbench/WorkbenchShell";

export default function WorkbenchPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-950 text-sm text-slate-400">
          Loading SubSplit Workbench...
        </div>
      }
    >
      <WorkbenchShell />
    </Suspense>
  );
}
