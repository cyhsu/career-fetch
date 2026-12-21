import { PageFrame } from "@/components/page-frame";
import { Skeleton } from "@/components/ui/skeleton";

export default function AutomationLoading() {
  return (
    <PageFrame className="space-y-5">
      <Skeleton className="h-10 w-52" />
      <Skeleton className="h-32 w-full" />
      <Skeleton className="h-44 w-full" />
    </PageFrame>
  );
}
