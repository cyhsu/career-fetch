import { Skeleton } from "@/components/ui/skeleton";

export default function ExperiencesLoading() {
  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-8" aria-busy="true">
      <Skeleton className="h-9 w-60" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}
