import { Skeleton } from "@/components/ui/skeleton";

export default function EvidenceLoading() {
  return (
    <div aria-busy="true" className="mx-auto max-w-3xl space-y-6 px-6 py-8">
      <Skeleton className="h-9 w-60" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
