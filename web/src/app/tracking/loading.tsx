import { Skeleton } from "@/components/ui/skeleton";

export default function TrackingLoading() {
  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-10" aria-busy="true">
      <Skeleton className="h-8 w-52" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24" />)}
      </div>
      <Skeleton className="h-32 w-full" />
    </div>
  );
}
