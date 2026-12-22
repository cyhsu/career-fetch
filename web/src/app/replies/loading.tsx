import { Skeleton } from "@/components/ui/skeleton";

export default function RepliesLoading() {
  return (
    <div className="mx-auto max-w-3xl space-y-4 px-6 py-10" aria-busy="true">
      <Skeleton className="h-8 w-52" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}
