import { PageHeaderSkeleton } from "@/components/common/page-header";

export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-[1280px] px-4 py-6 sm:px-6 lg:px-8" aria-busy="true">
      <PageHeaderSkeleton />
    </div>
  );
}
